// net-diff.mjs: the net change a deep-review manifest names, read from git. The review
// patches stay per commit for the lenses; size and boundary inputs read the net diff
// here, so a line a later commit took back is neither counted nor paired (I7, Q15, Q16).
//
// The net diff of each manifest strategy:
//   explicit-range, first-parent   `A..B` as `git diff A B`; a root-inclusive single
//                                  commit (a range with no `..`) against the empty tree;
//   working-tree, mode commit      HEAD^ against HEAD (the empty tree for a root commit);
//   working-tree, mode staged      `git diff --cached`;
//   working-tree, mode working     `git diff` (the index against the working tree);
//   working-tree, mode modified    `git diff HEAD`.
// A commit list (manifest.commits) whose range holds commits it does not name reads
// each named commit's own change, summed, so an unnamed commit in between never counts.
// Only the manifest's changedFiles count. Renames read as a delete plus an add.
// Anything else, or a git call that fails, throws: the callers print it as broken,
// never as an empty change (R1).
//
// Patch headers are read with fixed `a/` and `b/` prefixes, a trailing tab dropped and
// a quoted path read unquoted; a changed file whose numstat record adds lines but that
// has no parsed entry is returned as unparsed, never dropped. A deleted file is not.
//
// Importable: readManifest, gitRoot, reviewedRevision, netDiffArgs, netNumstat,
// netPatchedFiles, parsePatch, unparsedPaths.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { numstatRecords, unquoted } from "../../_shared/git-path.mjs";

// git's empty tree: what a root commit is compared against.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Manifest range values that name no revision.
const NO_RANGE = new Set(["", "(n/a)"]);
// The diff arguments of each working-tree mode.
const WORKING_MODES = {
	staged: ["--cached"],
	working: [],
	modified: ["HEAD"],
};

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

const fail = (why) => {
	throw new Error(why);
};

/** The review manifest at `path`; throws a readable error when it cannot be read. */
export function readManifest(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		return fail(`cannot read manifest ${path}: ${firstLine(error)}`);
	}
}

/** git's stdout in `root`; throws naming the call. Paths are printed as they are. */
function git(root, args) {
	try {
		return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 256 * 1024 * 1024,
		});
	} catch (error) {
		return fail(`git ${args[0]}: ${firstLine(error.stderr || error)}`);
	}
}

/** The repository root of `cwd`; throws outside a repository. */
export const gitRoot = (cwd) =>
	git(cwd, ["rev-parse", "--show-toplevel"]).trim();

/** True when `rev` names a commit in `root`. */
function isCommit(root, rev) {
	try {
		execFileSync(
			"git",
			["rev-parse", "--verify", "--quiet", `${rev}^{commit}`],
			{
				cwd: root,
				stdio: "ignore",
			},
		);
		return true;
	} catch {
		return false;
	}
}

/** The revision arguments of a committed range: `A..B` as `A B`, a lone revision
    against the empty tree. */
function rangeArgs(range) {
	if (NO_RANGE.has(range))
		return fail(`manifest range ${range || "(empty)"} names no revision`);
	const at = range.indexOf("..");
	return at < 0
		? [EMPTY_TREE, range]
		: [range.slice(0, at), range.slice(at + 2)];
}

/** The reviewed revision of a committed scope (its range's tip, or its lone revision),
    or null for the working tree, whose files are read from disk. Throws on a committed
    range that names no revision. */
export const reviewedRevision = (manifest) =>
	manifest.strategy === "working-tree"
		? null
		: rangeArgs(String(manifest.range ?? ""))[1];

/** The `git diff` revision arguments of `manifest`'s net change. */
export function netDiffArgs(manifest, root) {
	const { strategy, mode } = manifest;
	if (strategy === "explicit-range" || strategy === "first-parent")
		return rangeArgs(String(manifest.range ?? ""));
	if (strategy !== "working-tree")
		return fail(
			`manifest strategy ${strategy ?? "(none)"} names no reviewed change`,
		);
	if (mode === "commit")
		return [isCommit(root, "HEAD^") ? "HEAD^" : EMPTY_TREE, "HEAD"];
	if (Object.hasOwn(WORKING_MODES, mode)) return WORKING_MODES[mode];
	return fail(
		`manifest working-tree mode ${mode ?? "(none)"} is not one it reads`,
	);
}

/** True when the manifest's range holds exactly `count` commits. */
function rangeHolds(manifest, root, count) {
	const [base, tip] = rangeArgs(String(manifest.range ?? ""));
	return (
		Number(git(root, ["rev-list", "--count", `${base}..${tip}`]).trim()) ===
		count
	);
}

/** The `git diff` revision argument lists to read: the one net change, or, for a
    commit list whose range holds commits it does not name, each named commit's own
    change, so an unnamed commit in between is never counted. */
function diffRanges(manifest, root) {
	const commits = Array.isArray(manifest.commits) ? manifest.commits : [];
	const skipsCommits =
		commits.length > 0 && !rangeHolds(manifest, root, commits.length);
	return skipsCommits
		? commits.map((sha) => [`${sha}^`, sha])
		: [netDiffArgs(manifest, root)];
}

/** The manifest's changed files as a set; throws when it has no changedFiles list (an
    empty list is a change with no files, never an error). */
function changedSet(manifest) {
	if (!Array.isArray(manifest.changedFiles))
		fail("manifest has no changedFiles list");
	return new Set(manifest.changedFiles);
}

const DIFF = [
	"diff",
	"--no-ext-diff",
	"--no-textconv",
	"--no-color",
	"--no-renames",
	// Fixed prefixes: diff.mnemonicPrefix or diff.noPrefix never change the headers.
	"--src-prefix=a/",
	"--dst-prefix=b/",
];

/** Per changed file of the net change: `{ path, added, deleted }` (a binary file
    counts 0 lines), from `git diff --numstat -z`, summed over the diffRanges. */
export function netNumstat(manifest, root) {
	const files = changedSet(manifest);
	const sums = new Map();
	for (const range of diffRanges(manifest, root))
		for (const f of numstatRecords(
			git(root, [...DIFF, "--numstat", "-z", ...range, "--"]),
		)) {
			const sum = sums.get(f.path) ?? { path: f.path, added: 0, deleted: 0 };
			sums.set(f.path, {
				...sum,
				added: sum.added + f.added,
				deleted: sum.deleted + f.deleted,
			});
		}
	return [...sums.values()].filter((f) => files.has(f.path));
}

// ---- patch parsing ------------------------------------------------------------

const entryOf = (files, path) => {
	if (!files.has(path))
		files.set(path, { path, added: [], removed: 0, headers: [] });
	return files.get(path);
};

/** The new path a `+++ ` line names (a trailing tab dropped, a quoted path read
    unquoted, the `b/` prefix the run asks for removed), or null for a deleted file. */
const newPath = (line) => {
	const path = unquoted(line.slice(4));
	return path === "/dev/null" ? null : path.replace(/^b\//, "");
};

/** One hunk body line read into the open hunk; any other line closes it. */
function readHunkLine(state, line) {
	if (line.startsWith("+")) state.file.added.push(line.slice(1));
	else if (line.startsWith("-")) state.file.removed += 1;
	else if (!line.startsWith(" ") && !line.startsWith("\\"))
		return { ...state, hunk: false };
	return state;
}

/** One patch line read into the parse state (the current file and whether a hunk is open). */
function readPatchLine(state, files, line) {
	if (line.startsWith("diff --git ")) return { file: null, hunk: false };
	if (!state.hunk && line.startsWith("+++ ")) {
		const path = newPath(line);
		return { file: path && entryOf(files, path), hunk: false };
	}
	if (line.startsWith("@@")) {
		state.file?.headers.push(line.replace(/^@@[^@]*@@\s?/, ""));
		return { ...state, hunk: state.file != null };
	}
	return state.hunk ? readHunkLine(state, line) : state;
}

/** The files of one `git diff` patch, read into `files` (keyed by path; each with its
    added lines, removed-line count and hunk headers), which it returns. */
export function parsePatch(patch, files = new Map()) {
	let state = { file: null, hunk: false };
	for (const line of patch.split(/\r?\n/))
		state = readPatchLine(state, files, line);
	return files;
}

/** The paths of `numstat` records that added text lines but have no entry in the
    parsed `files`: a header the parser could not read, reported, never dropped. A
    record with no added line (a deleted file) has no new side to parse. */
export const unparsedPaths = (numstat, files) =>
	numstat.filter((f) => f.added > 0 && !files.has(f.path)).map((f) => f.path);

/** Every changed file of the net change, from `git diff -U0 --no-renames` summed over
    the diffRanges: `{ files, unparsed }`, `files` keyed by path as parsePatch reads
    them, `unparsed` the changed files with a numstat record but no parsed entry. */
export function netPatchedFiles(manifest, root) {
	const keep = changedSet(manifest);
	const files = new Map();
	for (const range of diffRanges(manifest, root))
		parsePatch(git(root, [...DIFF, "-U0", ...range, "--"]), files);
	for (const path of files.keys()) if (!keep.has(path)) files.delete(path);
	return { files, unparsed: unparsedPaths(netNumstat(manifest, root), files) };
}
