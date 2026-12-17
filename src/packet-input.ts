// packet-input.ts — what `odin packet` reads before it renders anything: the call's
// options, the feature folder the slice file sits in, the slice and intent texts, and in
// candidate mode the verified revisions and the patch. Everything here that cannot be
// read as asked throws: a packet is never built on a guess (degrade-distinguishes-broken).
// A slice file not given, and in candidate mode a base, candidate or patch not given, is
// left undefined here: packet.ts works it out (call-context.ts) or stops.
//
// Layout (docs/design/w1-cli-and-slices.md section 1): the slice file is
// `<repo>/.odin/artifacts/features/<slug>/slices/<NN>-<id>.md` and its intent is
// `<repo>/.odin/artifacts/features/<slug>/intent.md`. A slice file anywhere else (a flat
// `.odin/artifacts/designs/*.md` brief included) is broken in W1: a flat brief holds the
// whole feature, which is what the packet exists to avoid handing a reviewer.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, relative } from "node:path";
import { realArg, realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { UsageError } from "./contract.ts";
import { gitProblem, runGit } from "./git.ts";
import type { AbsPath, GivenPath, Rev } from "./packet-types.ts";

/** The modes of the review packet; `scout` builds the mechanism scout's packet
    (packet-scout.ts) instead. */
export const MODES = ["build", "intent", "candidate"] as const;
const ALL_MODES = [...MODES, "scout"] as const;
type Mode = (typeof ALL_MODES)[number];
const isMode = (value: string | undefined): value is Mode =>
	ALL_MODES.some((mode) => mode === value);

export type PacketOptions = {
	readonly mode: Mode;
	/** Scout mode only: why the scout is asked, the seam-fit line, files not to read. */
	readonly trigger: string | undefined;
	readonly seamFit: string | undefined;
	readonly doNotRead: readonly string[];
	readonly sliceFile: string;
	readonly slice: string | undefined;
	readonly base: string | undefined;
	readonly candidate: string | undefined;
	readonly patch: string | undefined;
	readonly evidence: readonly string[];
	readonly graph: string | undefined;
	readonly out: string | undefined;
	/** The packet goes to a model elsewhere: repository-relative paths only. */
	readonly forCross: boolean;
	/** What was worked out and not given (call-context.ts), or undefined. */
	readonly context?: string;
};

const CANDIDATE_ONLY = ["candidate", "patch", "evidence"] as const;
const SCOUT_ONLY = ["trigger", "seam-fit", "do-not-read"] as const;

const OPTIONS = {
	mode: { type: "string" },
	"slice-file": { type: "string" },
	slice: { type: "string" },
	base: { type: "string" },
	candidate: { type: "string" },
	patch: { type: "string" },
	evidence: { type: "string", multiple: true },
	graph: { type: "string" },
	out: { type: "string" },
	trigger: { type: "string" },
	"seam-fit": { type: "string" },
	"do-not-read": { type: "string", multiple: true },
	"for-cross": { type: "boolean" },
} as const;

type Values = ReturnType<typeof parseCall<typeof OPTIONS>>["values"];

/** The mode of a call; throws a UsageError for none or an unknown one. */
const modeOf = (mode: string | undefined): Mode => {
	if (isMode(mode)) return mode;
	throw new UsageError(
		mode === undefined
			? "--mode is required"
			: `unknown mode: ${mode} (expected build, intent, candidate or scout)`,
	);
};

/** The first of `names` given in `values`, or undefined. */
const firstGiven = (names: readonly (keyof Values)[], values: Values) =>
	names.find((name) => values[name] !== undefined);

/** Throws a UsageError for an option of `owner` mode only given in another mode. */
const checkOwned = (
	mode: Mode,
	owner: Mode,
	names: readonly (keyof Values)[],
	values: Values,
): void => {
	const extra = mode === owner ? undefined : firstGiven(names, values);
	if (extra) throw new UsageError(`--${extra} is for ${owner} mode only`);
};

/** Throws a UsageError for a candidate or scout option given in another mode, or
    `--graph` in scout mode (the scout packet has no graph). */
const checkModeOptions = (mode: Mode, values: Values): void => {
	checkOwned(mode, "candidate", CANDIDATE_ONLY, values);
	checkOwned(mode, "scout", SCOUT_ONLY, values);
	if (mode === "scout" && values.graph !== undefined)
		throw new UsageError("--graph is not for scout mode");
};

/** A call's options as given: the slice file may be left out. */
export type PacketCall = Omit<PacketOptions, "sliceFile"> & {
	readonly sliceFile: string | undefined;
};

/** The options of an `odin packet` call; throws a UsageError for a wrong one. */
export const parsePacketArgs = (args: readonly string[]): PacketCall => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const mode = modeOf(values.mode);
	checkModeOptions(mode, values);
	return {
		mode,
		sliceFile: values["slice-file"],
		slice: values.slice,
		base: values.base,
		candidate: values.candidate,
		patch: values.patch,
		evidence: values.evidence ?? [],
		graph: values.graph,
		out: values.out,
		trigger: values.trigger,
		seamFit: values["seam-fit"],
		doNotRead: values["do-not-read"] ?? [],
		forCross: values["for-cross"] ?? false,
	};
};

/** A text file read as LF. */
export type TextFile = {
	/** Canonical, `/`-separated: where the file is read from. */
	readonly abs: AbsPath;
	/** As the packet shows it: relative to the repository under review when inside it,
	    else `abs` (a slice file kept in the main checkout while the code is reviewed in
	    a linked worktree), so a reviewer in the repository can open it. */
	readonly rel: string;
	readonly text: string;
	readonly bytes: number;
};

export type Located = {
	/** The repository under review, canonical, `/`-separated: the git top level of the
	    cwd when the cwd is a worktree of the feature's repository, else `home`. Rules,
	    lane thresholds, git history and rendered paths are read from here. */
	readonly root: AbsPath;
	/** The folder holding the feature's `.odin/`, canonical. In a linked worktree with
	    `.odin/` gitignored the feature files live in the main checkout, so this can
	    differ from `root`. */
	readonly home: AbsPath;
	readonly feature: string;
	/** The slice id the file name gives (`01-s1.md` -> `s1`). */
	readonly fileSliceId: string;
	readonly slice: TextFile;
	/** Null when the feature has no `intent.md`. */
	readonly intent: TextFile | null;
};

/** A slice file's name in a feature's `slices/` folder: `<NN>-<id>.md`. */
const SLICE_NAME = String.raw`(\d+)-([^/]+)\.md`;

/** A slice file name: groups 1 and 2 are its number and its id (`01-s1.md`). */
export const SLICE_FILE_NAME = new RegExp(`^${SLICE_NAME}$`);

/** Groups: the folder holding `.odin`, the feature, the slice number and id. */
const FEATURE_SLICE = new RegExp(
	String.raw`^(.*)\/\.odin\/artifacts\/features\/([^/]+)\/slices\/${SLICE_NAME}$`,
);

/** The text of `path` with CRLF read as LF, and its size in bytes. */
const readText = (path: AbsPath) => {
	const raw = readFileSync(path, "utf-8");
	return { text: raw.replace(/\r\n/g, "\n"), bytes: Buffer.byteLength(raw) };
};

/** Throws unless `path` is a readable file; `what` names it in the message. */
const requireFile = (path: AbsPath, what: string): void => {
	if (!existsSync(path) || !statSync(path).isFile())
		throw new Error(`${what} is not a readable file: ${path}`);
};

/** The canonical output of `git rev-parse <flag>` in `dir`, or null outside a
    repository. */
const gitPath = (dir: AbsPath, flag: string): AbsPath | null => {
	const run = runGit(dir, ["rev-parse", "--path-format=absolute", flag]);
	return run.ok ? realPosix(run.stdout.trim()) : null;
};

/** The repository under review: the cwd's git top level when the cwd is a worktree
    of the same repository as `home` (one `--git-common-dir`), else `home`. */
const reviewRoot = (home: AbsPath, cwd: AbsPath): AbsPath => {
	const top = gitPath(cwd, "--show-toplevel");
	const common = top && gitPath(cwd, "--git-common-dir");
	return common && common === gitPath(home, "--git-common-dir") ? top : home;
};

/** `abs` relative to `root` when inside it, else `abs` itself. */
export const shownPath = (root: AbsPath, abs: AbsPath): string => {
	const rel = relative(root, abs).replaceAll("\\", "/");
	return rel.startsWith("..") || /^[A-Za-z]:/.test(rel)
		? abs.replaceAll("\\", "/")
		: rel;
};

/** `abs` relative to `root` when strictly inside it, else null. */
export const insidePath = (root: AbsPath, abs: AbsPath): string | null => {
	const rel = relative(root, abs).replaceAll("\\", "/");
	return rel === "" || rel.startsWith("..") || /^[A-Za-z]:/.test(rel)
		? null
		: rel;
};

/** `abs` as a `--for-cross` packet shows it: relative to the first of `roots` that holds
    it, else its file name only; never an absolute path. */
const crossPath = (roots: readonly AbsPath[], abs: AbsPath): string =>
	roots.map((root) => insidePath(root, abs)).find((rel) => rel !== null) ??
	basename(abs);

/** How the packet shows a path it found (not one the caller gave): relative to the
    repository, else absolute, or with `forCross` relative to the repository or the
    feature's checkout, else the file name. */
export const pathShower =
	(located: Pick<Located, "root" | "home">, forCross: boolean) =>
	(abs: AbsPath): string =>
		forCross
			? crossPath([located.root, located.home], abs)
			: shownPath(located.root, abs);

/** The feature folder, slice and intent of the slice file `sliceFile` (from `cwd`);
    with `forCross` their paths are never absolute. */
export const locate = (
	sliceFile: GivenPath,
	cwd: AbsPath,
	forCross = false,
): Located => {
	const path = realPosix(realArg(sliceFile, cwd));
	requireFile(path, "slice file");
	const m = FEATURE_SLICE.exec(path);
	if (!m)
		throw new Error(
			`slice file is not in the feature layout .odin/artifacts/features/<slug>/slices/<NN>-<id>.md: ${path}`,
		);
	const [, home = "", feature = "", , fileSliceId = ""] = m;
	const root = reviewRoot(home, cwd);
	const show = pathShower({ root, home }, forCross);
	const textFile = (abs: AbsPath): TextFile => ({
		abs,
		rel: show(abs),
		...readText(abs),
	});
	const intentPath = `${home}/.odin/artifacts/features/${feature}/intent.md`;
	return {
		root,
		home,
		feature,
		fileSliceId,
		slice: textFile(path),
		intent: existsSync(intentPath) ? textFile(intentPath) : null,
	};
};

/** A path for the rendered packet: repository-relative when inside it, else as given
    (with `forCross`, the file name only), so two runs with the same arguments render
    the same bytes. */
export const displayPath = (
	root: AbsPath,
	given: GivenPath,
	abs: AbsPath,
	forCross = false,
) => {
	const rel = insidePath(root, abs);
	if (rel !== null) return rel;
	return forCross ? basename(abs) : given.replaceAll("\\", "/");
};

/** The full commit id `rev` names in `root`; throws when it names none. */
export const verifyCommit = (root: AbsPath, rev: Rev, what: string) => {
	const run = runGit(root, ["rev-parse", "--verify", "-q", `${rev}^{commit}`]);
	if (!run.ok) throw new Error(`--${what} ${rev} does not name a commit`);
	return run.stdout.trim();
};

export type Revisions = { readonly base: string; readonly candidate: string };

/** Both revisions verified, base an ancestor of candidate; throws otherwise. */
export const verifyRevisions = (
	root: AbsPath,
	base: Rev,
	candidate: Rev,
): Revisions => {
	const revisions = {
		base: verifyCommit(root, base, "base"),
		candidate: verifyCommit(root, candidate, "candidate"),
	};
	if (revisions.base === revisions.candidate)
		throw new Error(
			"--candidate equals --base: the slice has no commit of its own",
		);
	const run = runGit(root, [
		"merge-base",
		"--is-ancestor",
		revisions.base,
		revisions.candidate,
	]);
	if (run.status === 1)
		throw new Error(
			`--base ${base} is not an ancestor of --candidate ${candidate}`,
		);
	if (!run.ok) throw new Error(`git merge-base failed: ${gitProblem(run)}`);
	return revisions;
};

export type Patch = {
	readonly display: string;
	readonly bytes: number;
	readonly sha256: string;
};

/** The patch file `given` (from `cwd`), read; throws when it cannot be read. */
export const readPatch = (
	root: AbsPath,
	given: GivenPath,
	cwd: AbsPath,
	forCross = false,
): Patch => {
	const abs = realPosix(realArg(given, cwd));
	requireFile(abs, "--patch");
	let bytes: Buffer;
	try {
		bytes = readFileSync(abs);
	} catch (error) {
		throw new Error(
			`--patch cannot be read: ${abs} (${error instanceof Error ? error.message : String(error)})`,
		);
	}
	return {
		display: displayPath(root, given, abs, forCross),
		bytes: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	};
};

/** `given` (from `cwd`) as a canonical `/`-separated path. */
export const absolutePath = (given: GivenPath, cwd: AbsPath): AbsPath =>
	realPosix(realArg(given, cwd));

/** The commit HEAD names in `root`, or null when it names none (no commit yet, or not a
    repository). */
export const runGitHead = (root: AbsPath): Rev | null => {
	const run = runGit(root, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
	return run.ok ? run.stdout.trim() : null;
};
