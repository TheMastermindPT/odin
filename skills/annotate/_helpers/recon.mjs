// recon.mjs: deterministic structure recon for the annotate skill. It replaces the
// counts and framework guesses a Grep/Glob-only agent could only estimate.
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/annotate/_helpers/recon.mjs" "<target-directory>"
//
// Files are the ones git sees under the target: tracked files plus untracked files
// that no ignore rule (.gitignore, .git/info/exclude, the global excludes file) hides,
// minus tracked files already deleted from disk. Untracked files count because a guide
// is written for the working tree the developer is about to commit; ignored files never
// count. Paths are named from the repository root.
//
// Output (labeled lines, then `---<block>---` sections, tab-separated rows):
//
//   target:     <repo-relative folder, "." for the root>
//   status:     ok | broken
//   files:      <N files under the target>
//   untracked:  <how many of those are untracked>
//   note:       <reason>              (a block was capped, files were left out, or a
//                                     manifest declares something recon does not read)
//   ---folders---       <folder>/ \t total=N \t direct=M   (total counts every subfolder)
//   ---workspaces---    <folder> \t name=<package name> \t via=<declaring manifest>
//   ---manifests---     <path> \t kind=<npm|pnpm-workspace|cargo|pyproject|go> \t name=<name>
//   ---dependencies---  <manifest> \t <section> \t <name>, <name>, ...
//   ---config-files---  <path> \t kind=<kind>
//   ---diagnostics---   broken \t <path or "target"> \t <reason>
//
// Exit 0 when everything was read. Exit 1 (status: broken) when the target cannot be
// counted (missing, not a folder, a symlink, ignored by git, spelled in another letter
// case than git's, outside a git repository, or git fails), or when a manifest cannot
// be read or parsed. Each broken case is a `---diagnostics---` row and a stderr line:
// `recon: broken: <reason>` for the target, `recon: broken: <path>: <reason>` for a
// manifest. A broken manifest is never listed as having no dependencies, and counts are
// never estimated. An empty folder is an exact 0: a note, exit 0. Exit 2 on a usage
// error.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { realPath, useRealCwd } from "../../_shared/real-path.mjs";
import { byFolder } from "./folder-order.mjs";
import {
	configKind,
	readManifest,
	unreadNotes,
	workspaceRows,
} from "./recon-manifests.mjs";

const FOLDER_ROW_CAP = 500;
const ROW_CAP = 300;

const GIT_MISSING = "git is not installed or not on PATH";

// git prints paths with `/` on every platform, so its output is used as is: on POSIX a
// backslash is an ordinary file-name character. Only paths built by Node (path.relative
// on Windows) are turned from the platform separator into `/`.
const toSlashes = (p) => p.split(sep).join("/");
const firstLine = (text) =>
	String(text ?? "")
		.trim()
		.split("\n")[0] ?? "";

/** Runs git in `cwd`; `{ ok, stdout }` or `{ ok: false, reason }`. */
const runGit = (args, cwd, extraEnv = {}) => {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		maxBuffer: 256 * 1024 * 1024,
		windowsHide: true,
		env: {
			...process.env,
			LC_ALL: "C",
			GIT_OPTIONAL_LOCKS: "0",
			GIT_LITERAL_PATHSPECS: "1",
			...extraEnv,
		},
	});
	if (res.error?.code === "ENOENT")
		return { ok: false, missing: true, reason: GIT_MISSING };
	if (res.error) return { ok: false, reason: firstLine(res.error.message) };
	if (res.status !== 0)
		return {
			ok: false,
			status: res.status,
			reason: firstLine(res.stderr) || `git exited ${res.status}`,
		};
	return { ok: true, stdout: res.stdout };
};

const zList = (stdout) => stdout.split("\0").filter(Boolean);

/** The distinct reason `git rev-parse --show-toplevel` failed. */
const rootFailure = (res, targetArg) => {
	if (res.missing) return res.reason;
	if (/not a git repository/i.test(res.reason))
		return `not a git repository: ${targetArg}`;
	return `git rev-parse failed: ${res.reason}`;
};

const isSymlink = (path) => {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
};

/** The repository root and the target named from it as the disk spells both (links and
    8.3 short names resolved), or a broken reason. */
const locate = (targetArg) => {
	if (isSymlink(resolve(targetArg)))
		return {
			broken: `target is a symlink: ${targetArg}; run recon on the folder it points to`,
		};
	const abs = realPath(targetArg);
	if (!existsSync(abs)) return { broken: `target not found: ${targetArg}` };
	if (!statSync(abs).isDirectory())
		return { broken: `target is not a folder: ${targetArg}` };
	const top = runGit(["rev-parse", "--show-toplevel"], abs);
	if (!top.ok) return { broken: rootFailure(top, targetArg) };
	const root = realPath(top.stdout.trim());
	const rel = toSlashes(relative(root, abs)) || ".";
	const wrongCase = caseMismatch(root, rel, targetArg);
	return wrongCase ? { broken: wrongCase } : { root, rel };
};

const sameLetters = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Why the target's letter case is wrong, or null: `rel`, its spelling on disk, is not
    git's, or it was typed in another case than git's. Only the tracked folders below the
    repository root count, so how the repository itself was reached does not matter, and
    an untracked folder has no git spelling to differ from. */
const caseMismatch = (root, rel, targetArg) => {
	if (rel === ".") return null;
	const depth = rel.split("/").length;
	const typed = resolve(targetArg).split(sep).slice(-depth).join("/");
	const asked = sameLetters(typed, rel) ? typed : rel;
	const { tracked, broken } = trackedFolder(root, rel);
	if (broken) return broken;
	const inGitCase = (path) =>
		[...tracked, ...path.split("/").slice(tracked.length)].join("/");
	const wrong = [rel, asked].find((path) => path !== inGitCase(path));
	if (!wrong) return null;
	const shown = wrong === asked ? asked : `${wrong} on disk`;
	return `target case does not match git: ${shown}, git tracks ${inGitCase(wrong)}`;
};

/** `{ tracked }`: the parts of the deepest tracked folder on the way to `rel`, spelled
    as git does ([] when git tracks none); or `{ broken }`. A tracked folder in another
    case counts only when the disk reads both as one, so it is none on a case-sensitive
    file system. */
const trackedFolder = (root, rel) => {
	const lists = gitLists(root, ".", { all: ["ls-files", "-z", "--cached"] });
	if (lists.broken) return lists;
	const parts = rel.split("/");
	for (let n = parts.length; n > 0; n -= 1) {
		const dir = parts.slice(0, n).join("/");
		const hits = new Set(
			lists.all
				.map((path) => path.split("/").slice(0, n + 1))
				.filter((path) => path.length > n)
				.map((path) => path.slice(0, n).join("/"))
				.filter((tracked) => sameLetters(tracked, dir)),
		);
		if (hits.has(dir)) return { tracked: parts.slice(0, n) };
		const onDisk = realPath(join(root, dir));
		const hit = [...hits].find((path) => realPath(join(root, path)) === onDisk);
		if (hit) return { tracked: hit.split("/") };
	}
	return { tracked: [] };
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Runs each git call in `calls` (name -> args) under `rel`; the -z lists by name, or
    `{ broken }` on the first failure. */
const gitLists = (root, rel, calls) => {
	const lists = {};
	for (const [key, args] of Object.entries(calls)) {
		const res = runGit([...args, "--", rel], root);
		if (!res.ok) return { broken: `git ls-files failed: ${res.reason}` };
		lists[key] = zList(res.stdout);
	}
	return lists;
};

/** Files git sees under `rel` (see the header) with the notes on what was left out, or
    a broken reason. `ls-files -t` tags each entry: S is outside a sparse checkout, ? is
    untracked. */
const listFiles = (root, rel) => {
	const lists = gitLists(root, rel, {
		tagged: [
			"ls-files",
			"-z",
			"-t",
			"--cached",
			"--others",
			"--exclude-standard",
		],
		deleted: ["ls-files", "-z", "--deleted"],
		staged: ["ls-files", "-z", "--stage"],
	});
	if (lists.broken) return lists;
	const sorted = sortEntries(root, lists);
	const files = [...sorted.seen.keys()].sort();
	const untracked = [...sorted.seen.values()].filter((t) => t === "?").length;
	return { files, untracked, notes: leftOutNotes(sorted) };
};

/** Splits the tagged entries into files, sparse entries (S and not on disk: the
    skip-worktree bit alone does not remove a file), submodules (gitlinks,
    mode 160000) and nested repositories (untracked folders git lists with a `/`). */
const sortEntries = (root, lists) => {
	const deleted = new Set(lists.deleted);
	const gitlinks = new Set(
		lists.staged
			.filter((line) => line.startsWith("160000 "))
			.map((line) => line.slice(line.indexOf("\t") + 1)),
	);
	const sorted = { seen: new Map(), sparse: 0, submodules: [], nested: [] };
	for (const entry of lists.tagged) {
		const [tag, path] = [entry[0], entry.slice(2)];
		if (tag === "S" && !existsSync(join(root, path))) sorted.sparse += 1;
		else if (gitlinks.has(path)) sorted.submodules.push(path);
		else if (path.endsWith("/")) sorted.nested.push(path.slice(0, -1));
		else if (!deleted.has(path)) sorted.seen.set(path, tag);
	}
	return sorted;
};

const NAMED_CAP = 20;

const nameList = (paths) => {
	const named = [...new Set(paths)].sort();
	const more = named.length - NAMED_CAP;
	const shown = named.slice(0, NAMED_CAP).join(", ");
	return more > 0 ? `${shown} and ${more} more` : shown;
};

/** The notes on what the counts leave out. */
const leftOutNotes = ({ sparse, submodules, nested }) => {
	const notes = [];
	if (sparse)
		notes.push(
			`sparse checkout: ${plural(sparse, "file")} outside the checkout ${sparse === 1 ? "is" : "are"} not counted`,
		);
	if (submodules.length)
		notes.push(`submodules not counted: ${nameList(submodules)}`);
	if (nested.length)
		notes.push(`nested repositories not counted: ${nameList(nested)}`);
	return notes;
};

const parentOf = (path) => {
	const cut = path.lastIndexOf("/");
	return cut < 0 ? "." : path.slice(0, cut);
};

const inside = (dir, rel) =>
	rel === "." || dir === rel || dir.startsWith(`${rel}/`);

/** Per-folder `{ dir, total, direct }` for every folder under `rel` holding a file. */
const countFolders = (files, rel) => {
	const counts = new Map();
	const bump = (dir, key) => {
		const row = counts.get(dir) ?? { dir, total: 0, direct: 0 };
		row[key] += 1;
		counts.set(dir, row);
	};
	for (const file of files) {
		let dir = parentOf(file);
		bump(dir, "direct");
		while (inside(dir, rel)) {
			bump(dir, "total");
			if (dir === rel || dir === ".") break;
			dir = parentOf(dir);
		}
	}
	return [...counts.values()]
		.filter((row) => row.total > 0)
		.sort((a, b) => byFolder(a.dir, b.dir));
};

/** Keeps the `cap` largest folders, in path order, and says so in `notes`. */
const capFolders = (rows, notes) => {
	if (rows.length <= FOLDER_ROW_CAP) return rows;
	notes.push(
		`folders: showing the ${FOLDER_ROW_CAP} largest of ${rows.length}; run recon on a subfolder for the rest`,
	);
	const kept = new Set(
		[...rows].sort((a, b) => b.total - a.total).slice(0, FOLDER_ROW_CAP),
	);
	return rows.filter((row) => kept.has(row));
};

const capRows = (label, rows, notes) => {
	if (rows.length <= ROW_CAP) return rows;
	notes.push(`${label}: showing ${ROW_CAP} of ${rows.length} rows`);
	return rows.slice(0, ROW_CAP);
};

/** Manifest facts for the files under the target, and the manifests that broke. */
const readManifests = (root, files) => {
	const manifests = [];
	const broken = [];
	for (const path of files) {
		if (/(^|\/)node_modules\//.test(path)) continue;
		const read = readManifest(path, () =>
			readFileSync(join(root, path), "utf-8"),
		);
		if (!read) continue;
		if (read.broken) broken.push({ path, reason: read.broken });
		else manifests.push({ path, ...read });
	}
	return { manifests, broken };
};

const manifestRow = (m) =>
	`${m.path}\tkind=${m.kind}${m.name ? `\tname=${m.name}` : ""}`;

const dependencyRows = (manifests) =>
	manifests.flatMap((m) =>
		Object.entries(m.dependencies)
			.filter(([, names]) => names.length > 0)
			.map(([section, names]) => `${m.path}\t${section}\t${names.join(", ")}`),
	);

/** The manifest blocks of the report. */
const manifestBlocks = (manifests, files, notes) => {
	const configs = files
		.map((path) => ({ path, kind: configKind(path) }))
		.filter((c) => c.kind)
		.map((c) => `${c.path}\tkind=${c.kind}`);
	return {
		workspaces: capRows("workspaces", workspaceRows(manifests), notes),
		manifests: capRows("manifests", manifests.map(manifestRow), notes),
		dependencies: capRows("dependencies", dependencyRows(manifests), notes),
		"config-files": capRows("config-files", configs, notes),
	};
};

const folderRow = (row) =>
	`${row.dir === "." ? "." : row.dir}/\ttotal=${row.total}\tdirect=${row.direct}`;

/** Whether git ignores `rel`, or the files in it: `{ ignored }` or `{ broken }`.
    check-ignore exits 0 when the path is ignored and 1 when it is not. */
const ignoredByGit = (root, rel) => {
	// check-ignore takes paths, not pathspecs, and refuses the literal-pathspec switch.
	const res = runGit(["check-ignore", "-q", "--", rel], root, {
		GIT_LITERAL_PATHSPECS: "0",
	});
	if (res.ok) return { ignored: true };
	if (res.status !== 1)
		return { broken: `git check-ignore failed: ${res.reason}` };
	const lists = gitLists(root, rel, { ignored: IGNORED_FILES });
	return lists.broken ? lists : { ignored: lists.ignored.length > 0 };
};

const IGNORED_FILES = [
	"ls-files",
	"-z",
	"--others",
	"--ignored",
	"--exclude-standard",
	"--directory",
	"--no-empty-directory",
];

/** Why a target holds no files: `{ broken }` when the 0 is not the folder's real
    content (git ignores it), else `{ note }` (an empty folder: the 0 is exact). */
const whyEmpty = (root, rel) => {
	if (rel === ".") return { note: EMPTY_NOTE };
	const ignored = ignoredByGit(root, rel);
	if (ignored.broken) return ignored;
	if (ignored.ignored) return { broken: `target is ignored by git: ${rel}` };
	return { note: EMPTY_NOTE };
};

const EMPTY_NOTE = "no files git sees under the target";

/** Everything recon learned about one located target. */
const reconTarget = ({ root, rel }) => {
	const listed = listFiles(root, rel);
	if (listed.broken)
		return { rel, broken: [{ path: "target", reason: listed.broken }] };
	const empty = listed.files.length === 0 ? whyEmpty(root, rel) : {};
	if (empty.broken)
		return { rel, broken: [{ path: "target", reason: empty.broken }] };
	const notes = [...listed.notes, ...(empty.note ? [empty.note] : [])];
	const { manifests, broken } = readManifests(root, listed.files);
	notes.push(...unreadNotes(manifests));
	return {
		rel,
		broken,
		notes,
		files: listed.files.length,
		untracked: listed.untracked,
		blocks: {
			folders: capFolders(countFolders(listed.files, rel), notes).map(
				folderRow,
			),
			...manifestBlocks(manifests, listed.files, notes),
		},
	};
};

const BLOCK_ORDER = [
	"folders",
	"workspaces",
	"manifests",
	"dependencies",
	"config-files",
];

/** The report text for a recon result. */
const formatReport = (result) => {
	const status = result.broken.length ? "broken" : "ok";
	const lines = [`target:     ${result.rel}`, `status:     ${status}`];
	if (result.blocks) {
		lines.push(`files:      ${result.files}`);
		lines.push(`untracked:  ${result.untracked}`);
	}
	for (const note of result.notes ?? []) lines.push(`note:       ${note}`);
	for (const label of BLOCK_ORDER) {
		lines.push(`---${label}---`);
		lines.push(...(result.blocks?.[label] ?? []));
	}
	lines.push("---diagnostics---");
	lines.push(...result.broken.map((b) => `broken\t${b.path}\t${b.reason}`));
	return `${lines.join("\n")}\n`;
};

const USAGE =
	'usage: recon.mjs "<target-directory>"   (one folder; defaults to the current folder)';

/** Runs the CLI on `argv`; `{ exitCode, stdout, stderr }`. */
const runCli = (argv) => {
	const args = argv.map((a) => a.trim()).filter(Boolean);
	if (args.length > 1 || args.some((a) => a.startsWith("--")))
		return { exitCode: 2, stdout: "", stderr: `recon: ${USAGE}\n` };
	const targetArg = args[0] ?? ".";
	useRealCwd();
	const located = locate(targetArg);
	const result = located.broken
		? {
				rel: toSlashes(targetArg),
				broken: [{ path: "target", reason: located.broken }],
			}
		: reconTarget(located);
	const stderr = result.broken
		.map((b) =>
			b.path === "target"
				? `recon: broken: ${b.reason}\n`
				: `recon: broken: ${b.path}: ${b.reason}\n`,
		)
		.join("");
	return {
		exitCode: result.broken.length ? 1 : 0,
		stdout: formatReport(result),
		stderr,
	};
};

const { exitCode, stdout, stderr } = runCli(process.argv.slice(2));
process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = exitCode;
