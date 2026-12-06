// guidance-staleness.ts — how far each guidance file has fallen behind the code it
// describes, read from git alone (no state file). The guidance files are:
//   - every AGENTS.md and CLAUDE.md at any depth that `git ls-files` lists (tracked, or
//     untracked and not ignored), a CLAUDE.md that only says `@AGENTS.md` (a shim,
//     agents-shim.mjs) left out;
//   - every `.odin/guidance/**/architecture.md` on disk (`.odin/` may be gitignored),
//     found with lstat, so a link to a missing file is broken, never absent.
// Each file is, in this order:
//   - unknown (broken link) when it is a link to nothing, or unknown (cannot read it:
//     <code>) when its stat fails (EACCES, ELOOP), never a crash of the report;
//   - uncommitted when it is untracked or changed (and not ignored);
//   - unknown (not tracked in git) when git has never committed it (an unborn branch
//     included; a HEAD that resolves to no commit and is not unborn makes the whole
//     report unknown, never "not tracked");
//   - else stale or fresh: L is its last commit, and the count is the commits since L
//     (`L..HEAD`) that touch its folder, the file itself and every subfolder that has
//     its own guidance left out (`:(exclude)` pathspecs). The root counts only the
//     commits that touch a manifest (source-vocab.mjs isManifest) or add or remove a
//     top-level entry. It is stale when the count is over its threshold:
//     `.odin/config.json` guidance.stale_after (default 20), root_stale_after for the
//     root (default 5). A stale file carries its refresh scope, `git diff --stat
//     L..HEAD` over the same pathspecs.
// Every history or tree read (`log`, `rev-list`, `diff`, `cat-file`) runs with
// GIT_NO_LAZY_FETCH=1: a partial clone never fetches a missing object for it, the read
// fails and the file is unknown. `status` and `ls-files` read only the index and the
// worktree, so they are exempt.
// A git call that fails makes that file unknown (<why>), and a repository git cannot
// read, or a config that cannot be used, makes the whole report unknown: never fresh
// (degrade-distinguishes-broken). Every git call runs with `--no-optional-locks`, so
// reading never refreshes the index. `root` is the repository's top folder: paths are
// from it.

import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isAgentsShim } from "../skills/_shared/agents-shim.mjs";
import {
	GUIDANCE_ROOT,
	INLINE_GUIDE,
	SHADOW_GUIDE,
} from "../skills/_shared/guidance-paths.mjs";
import {
	type GuidanceConfig,
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { isManifest } from "../skills/_shared/source-vocab.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";

/** Why a gitignored guidance file git never committed cannot be judged. */
export const NOT_TRACKED = "not tracked in git";
const BROKEN_LINK = "broken link: its target is missing";

const INLINE_KINDS = {
	[INLINE_GUIDE]: "agents",
	"CLAUDE.md": "claude",
} as const;

type GuidanceKind = "agents" | "claude" | "shadow";
export type GuidanceState = "fresh" | "stale" | "uncommitted" | "unknown";

export type GuidanceFile = {
	/** From the repository root, `/`-separated. */
	readonly path: string;
	readonly kind: GuidanceKind;
	/** The folder it describes ("" for the root). */
	readonly folder: string;
	readonly state: GuidanceState;
	/** The commits counted since it last changed (fresh and stale only). */
	readonly commits?: number;
	readonly threshold: number;
	/** Why it is unknown. */
	readonly why?: string;
	/** What to refresh it from (stale only): `git diff --stat L..HEAD`. */
	readonly scope?: string;
};

export type GuidanceReport =
	| { readonly status: "ok"; readonly files: readonly GuidanceFile[] }
	| { readonly status: "unknown"; readonly why: string };

type Found = {
	readonly path: string;
	readonly kind: GuidanceKind;
	readonly folder: string;
	readonly broken?: string;
};

/** A fact that could not be read: it makes a file, or the report, unknown. */
class Unreadable extends Error {}

/** One read-only git question: its arguments, what it reads (for the reason it
    failed), its stdin when it has one, and the environment laid over git's. */
type GitAsk = {
	readonly args: readonly string[];
	readonly what: string;
	readonly input?: string;
	/** The call reads only the index and the worktree (`status`, `ls-files`), so it
	    can never fetch an object and runs without GIT_NO_LAZY_FETCH. */
	readonly indexOnly?: true;
};

/** A partial clone may lack an old blob or tree: never fetch one to read history. */
const NO_LAZY_FETCH = { GIT_NO_LAZY_FETCH: "1" } as const;

/** A commit id or a revision naming one. */
type Rev = string;

/** The one read boundary: every history or tree read (`log`, `rev-list`, `diff`,
    `cat-file`) runs with GIT_NO_LAZY_FETCH=1; only an indexOnly ask runs without it.
    hasHeadAt, isAbsentRef and requireTop read refs and the top folder only. */
const read = (
	root: AbsPath,
	{ args, what, input, indexOnly }: GitAsk,
): string => {
	const env = indexOnly ? undefined : NO_LAZY_FETCH;
	const run = runGit(root, ["--no-optional-locks", ...args], input, env);
	if (!run.ok) throw new Unreadable(`${what}: ${gitProblem(run)}`);
	return run.stdout;
};

const nameOf = (path: RepoPath): string =>
	path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: RepoPath): RepoPath =>
	path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

const isShimAt = (root: AbsPath, path: RepoPath): boolean => {
	try {
		return isAgentsShim(readFileSync(join(root, path), "utf-8"));
	} catch {
		return false; // deleted from disk: a change, judged below, never a shim
	}
};

/** The AGENTS.md and CLAUDE.md files git lists, shims left out. */
const inlineFiles = (root: AbsPath): Found[] =>
	[
		...new Set(
			nulFields(
				read(root, {
					args: [
						"ls-files",
						"-z",
						"--cached",
						"--others",
						"--exclude-standard",
						"--",
						`:(glob)**/${INLINE_GUIDE}`,
						":(glob)**/CLAUDE.md",
					],
					what: "cannot list the guidance files",
					indexOnly: true,
				}),
			),
		),
	]
		.filter((path) => !(nameOf(path) === "CLAUDE.md" && isShimAt(root, path)))
		.map((path) => ({
			path,
			kind: INLINE_KINDS[nameOf(path) as keyof typeof INLINE_KINDS],
			folder: folderOf(path),
		}));

/** Why the shadow file at `abs` cannot be judged, or null: a link to nothing, or a
    stat that fails (EACCES, ELOOP, ENOTDIR: that file's reason, never a crash). */
const shadowProblem = (abs: string): string | null => {
	try {
		return statSync(abs, { throwIfNoEntry: false }) === undefined
			? BROKEN_LINK
			: null;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "an error";
		return `cannot read it: ${code}`;
	}
};

/** One shadow file found at `path`: broken when it is a link to nothing or cannot be
    looked at. */
const shadowFile = (root: AbsPath, path: RepoPath): Found => {
	const broken = shadowProblem(join(root, path));
	return {
		path,
		kind: "shadow",
		folder: folderOf(path.slice(GUIDANCE_ROOT.length + 1)),
		...(broken === null ? {} : { broken }),
	};
};

/** The entries of the folder `rel`, or none when nothing is there; a folder that is
    there but cannot be read is Unreadable. */
const entriesOf = (root: AbsPath, rel: RepoPath) => {
	const abs = join(root, rel);
	try {
		return readdirSync(abs, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" && !lstatSync(abs, { throwIfNoEntry: false }))
			return [];
		const why = code === "ENOENT" ? "a link to a missing folder" : code;
		throw new Unreadable(`cannot read ${rel}: ${why}`);
	}
};

/** Every `.odin/guidance/**\/architecture.md` on disk, links not followed. */
const shadowFiles = (root: AbsPath): Found[] => {
	const found: Found[] = [];
	const walk = (rel: RepoPath): void => {
		for (const entry of entriesOf(root, rel)) {
			const child = `${rel}/${entry.name}`;
			if (entry.isDirectory()) walk(child);
			else if (entry.name === SHADOW_GUIDE) found.push(shadowFile(root, child));
		}
	};
	walk(GUIDANCE_ROOT);
	return found;
};

type Worktree = ReadonlyMap<RepoPath, "changed" | "untracked" | "ignored">;

/** How git sees each of `paths` in the worktree; a path it does not list is clean. */
const worktreeOf = (root: AbsPath, paths: readonly RepoPath[]): Worktree => {
	if (paths.length === 0) return new Map();
	const out = read(root, {
		args: [
			"status",
			"--porcelain=v1",
			"-z",
			"--ignored",
			"--untracked-files=all",
			"--no-renames",
			"--",
			...paths.map((path) => `:(literal)${path}`),
		],
		what: "cannot read the worktree status",
		indexOnly: true,
	});
	return new Map(
		nulFields(out).map((entry) => {
			const code = entry.slice(0, 2);
			const state =
				code === "??" ? "untracked" : code === "!!" ? "ignored" : "changed";
			return [entry.slice(3), state] as const;
		}),
	);
};

type Context = {
	readonly root: AbsPath;
	readonly config: GuidanceConfig;
	readonly folders: readonly RepoPath[];
	readonly worktree: Worktree;
	readonly hasHead: boolean;
};

/** The pathspecs a file's commits are counted over: its folder, without the file and
    without every subfolder that has guidance of its own. */
const pathspecsOf = (ctx: Context, file: Found): string[] => {
	const inside = (folder: RepoPath) =>
		file.folder === "" ? folder !== "" : folder.startsWith(`${file.folder}/`);
	const subfolders = [...new Set(ctx.folders.filter(inside))];
	return [
		file.folder === "" ? "." : `:(literal)${file.folder}`,
		`:(exclude,literal)${file.path}`,
		...subfolders.map((folder) => `:(exclude,literal)${folder}`),
	];
};

type Commit = {
	readonly sha: string;
	readonly changes: readonly { status: string; path: string }[];
};

/** The commits of `git log -z --format=%x01%H --name-status`. */
const commitsOf = (out: string): Commit[] =>
	out
		.split("\x01")
		.filter((chunk) => chunk !== "")
		.map((chunk) => {
			const [head = "", ...rest] = chunk.split("\0");
			const tokens = rest
				.map((token) => token.replace(/^\n+/, ""))
				.filter((token) => token !== "");
			const changes = [];
			for (let i = 0; i + 1 < tokens.length; i += 2)
				changes.push({ status: tokens[i] ?? "", path: tokens[i + 1] ?? "" });
			return { sha: head.trim(), changes };
		});

/** True when `commit` touches a manifest or adds or removes a top-level file. */
const touchesRootDirectly = ({ changes }: Commit): boolean =>
	changes.some(
		({ status, path }) =>
			isManifest(path) ||
			(!path.includes("/") && (status === "A" || status === "D")),
	);

/** The `git cat-file --batch-check` questions that tell whether `commit` adds (its
    parent lacks it) or removes (it lacks it) a top-level folder. */
const folderQuestions = ({ sha, changes }: Commit): string[] => [
	...new Set(
		changes
			.filter(({ status, path }) => path.includes("/") && /^[AD]$/.test(status))
			.map(({ status, path }) => {
				const top = path.slice(0, path.indexOf("/"));
				return status === "A" ? `${sha}^:${top}` : `${sha}:${top}`;
			}),
	),
];

/** The root's count: the commits since `last` that touch a manifest or add or remove a
    top-level entry. */
const rootCount = (ctx: Context, last: Rev, specs: readonly string[]) => {
	const commits = commitsOf(
		read(ctx.root, {
			args: [
				"log",
				"-z",
				"--format=%x01%H",
				"--name-status",
				"--no-renames",
				`${last}..HEAD`,
				"--",
				...specs,
			],
			what: "cannot read the root's history",
		}),
	);
	const direct = commits.filter(touchesRootDirectly);
	const asked = commits
		.filter((commit) => !direct.includes(commit))
		.flatMap((commit) =>
			folderQuestions(commit).map((question) => ({
				sha: commit.sha,
				question,
			})),
		);
	if (asked.length === 0) return direct.length;
	const answers = read(ctx.root, {
		args: ["cat-file", "--batch-check"],
		what: "cannot read the root's top-level entries",
		input: `${asked.map((a) => a.question).join("\n")}\n`,
	}).split("\n");
	const moved = new Set(
		asked.filter((_, i) => answers[i]?.endsWith(" missing")).map((a) => a.sha),
	);
	return direct.length + moved.size;
};

/** A file's count of commits since `last`. */
const countSince = (ctx: Context, file: Found, last: Rev): number => {
	const specs = pathspecsOf(ctx, file);
	if (file.folder === "") return rootCount(ctx, last, specs);
	const out = read(ctx.root, {
		args: ["rev-list", "--count", `${last}..HEAD`, "--", ...specs],
		what: `cannot count the commits since ${file.path}`,
	});
	return Number.parseInt(out.trim(), 10);
};

/** Fresh or stale by the commits since the file last changed. */
const judgeCommitted = (ctx: Context, file: Found, threshold: number) => {
	const last = ctx.hasHead
		? read(ctx.root, {
				args: ["log", "-1", "--format=%H", "--", `:(literal)${file.path}`],
				what: `cannot read the history of ${file.path}`,
			}).trim()
		: "";
	if (last === "") return { state: "unknown", why: NOT_TRACKED } as const;
	const commits = countSince(ctx, file, last);
	if (commits <= threshold) return { state: "fresh", commits } as const;
	const scope = read(ctx.root, {
		args: ["diff", "--stat", `${last}..HEAD`, "--", ...pathspecsOf(ctx, file)],
		what: `cannot read the changes since ${file.path}`,
	}).trimEnd();
	return { state: "stale", commits, scope } as const;
};

/** One file judged (see the header). */
const judge = (ctx: Context, file: Found): GuidanceFile => {
	const threshold =
		file.folder === "" ? ctx.config.root_stale_after : ctx.config.stale_after;
	const { path, kind, folder } = file;
	const base = { path, kind, folder, threshold };
	if (file.broken) return { ...base, state: "unknown", why: file.broken };
	const seen = ctx.worktree.get(path);
	if (seen === "changed" || seen === "untracked")
		return { ...base, state: "uncommitted" };
	try {
		return { ...base, ...judgeCommitted(ctx, file, threshold) };
	} catch (error) {
		if (!(error instanceof Unreadable)) throw error;
		return { ...base, state: "unknown", why: error.message };
	}
};

/** The repository's guidance setup at `root`, or why it cannot be read. */
const contextOf = (root: AbsPath, found: readonly Found[]): Context => {
	let config: GuidanceConfig;
	try {
		config = loadOdinConfig(root).guidance;
	} catch (error) {
		if (error instanceof OdinConfigError) throw new Unreadable(error.message);
		throw error;
	}
	return {
		root,
		config,
		folders: found.map((file) => file.folder),
		worktree: worktreeOf(
			root,
			found.map((file) => file.path),
		),
		hasHead: hasHeadAt(root),
	};
};

/** True when HEAD names a commit, false on an unborn branch (HEAD names a branch with
    no ref yet); Unreadable for a HEAD that is neither (lane.mjs headBase's rule). */
const hasHeadAt = (root: AbsPath): boolean => {
	const quiet = ["--no-optional-locks", "rev-parse", "--verify", "--quiet"];
	if (runGit(root, [...quiet, "HEAD^{commit}"]).ok) return true;
	const branch = runGit(root, [
		"--no-optional-locks",
		"symbolic-ref",
		"--quiet",
		"HEAD",
	]);
	const ref = branch.ok ? branch.stdout.trim() : "";
	if (ref !== "" && isAbsentRef(root, ref)) return false;
	throw new Unreadable("HEAD does not name a commit (git rev-parse failed)");
};

/** True when `ref` is not there at all (git lists nothing for it and warns of
    nothing), so a branch at it is unborn, not broken. */
const isAbsentRef = (root: AbsPath, ref: string): boolean => {
	const run = runGit(root, [
		"--no-optional-locks",
		"for-each-ref",
		"--format=%(refname)",
		ref,
	]);
	return run.ok && run.stdout.trim() === "" && run.stderr.trim() === "";
};

/** Throws Unreadable unless `root` is the top folder of a git repository. */
const requireTop = (root: AbsPath): void => {
	const run = runGit(root, [
		"--no-optional-locks",
		"rev-parse",
		"--show-prefix",
	]);
	if (!run.ok) throw new Unreadable(`not a git repository: ${gitProblem(run)}`);
	if (run.stdout.trim() !== "")
		throw new Unreadable("not the repository's top folder");
};

/** Every guidance file of the repository at `root`, judged; with `only`, just the
    files at those paths (every file still bounds the others' folders). */
export const guidanceStaleness = (
	root: AbsPath,
	only?: readonly RepoPath[],
): GuidanceReport => {
	try {
		requireTop(root);
		const found = [...inlineFiles(root), ...shadowFiles(root)].sort((a, b) =>
			a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
		);
		const ctx = contextOf(root, found);
		const wanted = only ? new Set(only) : null;
		return {
			status: "ok",
			files: found
				.filter((file) => wanted === null || wanted.has(file.path))
				.map((file) => judge(ctx, file)),
		};
	} catch (error) {
		if (!(error instanceof Unreadable)) throw error;
		return { status: "unknown", why: error.message };
	}
};

/** What a rule-file listing adds beside `file`: ` (stale: N commits)`,
    ` (uncommitted)`, ` (staleness unknown: <why>)` (never shown like fresh), or
    nothing for a fresh file. */
export const guidanceNote = (file: GuidanceFile | undefined): string => {
	if (file?.state === "stale") return ` (stale: ${file.commits} commits)`;
	if (file?.state === "uncommitted") return " (uncommitted)";
	if (file?.state === "unknown")
		return ` (staleness unknown: ${file.why ?? "unknown"})`;
	return "";
};

/** How many of `files` are in each state. */
export const countStates = (
	files: readonly GuidanceFile[],
): Record<GuidanceState, number> => {
	const counts = { fresh: 0, stale: 0, uncommitted: 0, unknown: 0 };
	for (const file of files) counts[file.state] += 1;
	return counts;
};
