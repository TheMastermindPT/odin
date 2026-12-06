// git-rev.ts: what a range changes and one file read as it is at a revision, through git
// only (never the working tree). `changedPaths` lists the paths a range changes;
// `textAt` reads a path the caller knows is there; `objectAt` names the object a path
// holds; `fileAt` tells a path that is
// not at the revision (undefined, nor any folder on the way to it) from one that is there
// but cannot be read as a file: a link, a folder or a submodule on the way or at the
// path, or a git error, each throws (degrade-distinguishes-broken). Only `git ls-tree`
// listing nothing is "not there"; a failing `git show` never is.

import { looksBinary } from "../skills/_shared/lane.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { blobSizes, MAX_BLOB_BYTES, readBlobs } from "./scan-git.ts";

const FILE_MODES = new Set(["100644", "100755"]);
const FOLDER_MODE = "040000";

/** The paths `from..to` changes, a rename read as a deletion and an addition; only
    those of git's `--diff-filter` letters when given. Throws when git cannot list them. */
export const changedPaths = (
	root: string,
	{ from, to }: { readonly from: string; readonly to: string },
	filter?: string,
): string[] => {
	const only = filter === undefined ? [] : [`--diff-filter=${filter}`];
	const args = ["diff", "--name-only", "-z", "--no-renames", ...only];
	const run = runGit(root, [...args, from, to, "--"]);
	if (!run.ok)
		throw new Error(`cannot list the range's files: ${gitProblem(run)}`);
	return nulFields(run.stdout);
};

/** A path at a revision of the repository at `root`. */
export type Place = {
	readonly root: string;
	readonly rev: string;
	readonly path: string;
};

/** The text of `place`; throws when git cannot read it. */
export const textAt = ({ root, rev, path }: Place): string => {
	const run = runGit(root, ["show", `${rev}:${path}`]);
	if (!run.ok)
		throw new Error(`cannot read ${path} at ${rev}: ${gitProblem(run)}`);
	return run.stdout;
};

/** One `ls-tree` entry: its mode and object. */
type Entry = { readonly mode: string; readonly oid: string };

/** `<mode> SP <type> SP <object> TAB <path>`. */
const LS_TREE_RECORD = /^(?<mode>\S+) \S+ (?<oid>\S+)\t/;

/** The records `git ls-tree` lists for `place`; throws when git cannot list them. */
const lsTree = ({ root, rev, path }: Place): string[] => {
	const run = runGit(root, [
		"--literal-pathspecs",
		"ls-tree",
		"-z",
		rev,
		"--",
		path,
	]);
	if (!run.ok)
		throw new Error(`cannot list ${path} at ${rev}: ${gitProblem(run)}`);
	return nulFields(run.stdout);
};

/** The entry its revision lists `place` with, or undefined when it lists nothing. */
const entryAt = (place: Place): Entry | undefined => {
	const found = LS_TREE_RECORD.exec(lsTree(place)[0] ?? "")?.groups;
	return found === undefined
		? undefined
		: { mode: found.mode ?? "", oid: found.oid ?? "" };
};

/** The size of the blob `oid` in `repo` when it can be read whole, else null. */
const readableSize = (repo: { readonly top: string }, { oid }: Entry) => {
	const size = blobSizes(repo, [oid]).get(oid);
	return size == null || size > MAX_BLOB_BYTES ? null : size;
};

/** How a Git LFS pointer starts: the file's real text is stored elsewhere. */
const LFS_POINTER = "version https://git-lfs.github.com/spec/v1";

/** The text of the file blob `entry` in `root`, or null when it is too large,
    unreadable, binary (a NUL byte, as UTF-16 has) or a Git LFS pointer. */
const blobText = (
	repo: { readonly top: string },
	entry: Entry,
): string | null => {
	const size = readableSize(repo, entry);
	if (size === null) return null;
	const bytes = readBlobs(repo, [{ oid: entry.oid, size }]).get(entry.oid);
	if (bytes == null || looksBinary(bytes)) return null;
	const text = bytes.toString("utf-8");
	return text.startsWith(LFS_POINTER) ? null : text;
};

/** The object `place` names at its revision (a blob, a link or a folder), or
    undefined when its revision lists nothing there. Throws when git cannot list it. */
export const objectAt = (place: Place): string | undefined =>
	entryAt(place)?.oid;

/** The text of `place`, or null when it is not a text file: not a 100644/100755
    blob, or one blobText cannot read. Throws when its revision lists nothing there
    or git cannot list it. */
export const textBlobAt = (place: Place): string | null => {
	const entry = entryAt(place);
	if (entry === undefined)
		throw new Error(`${place.path} is not at ${place.rev}`);
	return FILE_MODES.has(entry.mode)
		? blobText({ top: place.root }, entry)
		: null;
};

/** Throws when a folder on the way to `path` is there at `rev` but is not a folder. */
const checkFolders = (place: Place): void => {
	const parts = place.path.split("/").slice(0, -1);
	parts.forEach((_, i) => {
		const folder = parts.slice(0, i + 1).join("/");
		const mode = entryAt({ ...place, path: folder })?.mode;
		if (mode !== undefined && mode !== FOLDER_MODE)
			throw new Error(
				`${place.path} at ${place.rev}: ${folder} is not a folder (mode ${mode})`,
			);
	});
};

/** The text of `place`, or undefined when it is not there. */
export const fileAt = (place: Place): string | undefined => {
	const mode = entryAt(place)?.mode;
	if (mode === undefined) {
		checkFolders(place);
		return undefined;
	}
	if (!FILE_MODES.has(mode))
		throw new Error(`${place.path} at ${place.rev}: not a file (mode ${mode})`);
	return textAt(place);
};
