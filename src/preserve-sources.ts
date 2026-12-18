// preserve-sources.ts: the files `odin preserve` (preserve.ts) copies from one linked
// worktree, in two steps: listSources names them with their sizes (so the budget is
// checked before a byte is read), readSources reads and judges each once.
//
//   worktree side   every file under `<top>/.odin/` git does not track
//                   (`git ls-files -z --others -- .odin`, ignored files included)
//                   or, once the `.git` file is gone (a removal stopped part
//                   way), every file that remains there
//   git-dir side    every file under `<git-dir>/odin/` (verdicts.jsonl, handoff.json,
//                   last-answer.json, reprove-red/)
//
// Links come from the lstat walk (preserve-walk.ts), never from git's listing: Git
// for Windows lists the files behind a junction, and nothing behind one whose target
// holds only empty folders. The walk never enters a link; each is skipped with the
// reason `link`. A secret file by name (secretPathKind, the secret-read guard's rules)
// is skipped before it is read; by content (preserve-text.ts) after. Everything is
// sorted by side, then path.
//
// Broken (a thrown Error): git cannot list, a listed entry ending in `/` (a nested
// repository: git does not list its files), a folder that cannot be walked, a file that
// cannot be read or vanished while read, or something that is no file, folder or link.
//
// Importable: listSources, readSources, collectSources, differingPath, Collected,
// Entry, Listed, Skip, Worktree.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { secretPathKind } from "../skills/_shared/source-vocab.mjs";
import { gitProblem, runGit } from "./git.ts";
import { contentSkip } from "./preserve-text.ts";
import { type Walk, walkTree } from "./preserve-walk.ts";

type Side = "worktree" | "git-dir";
export type Entry = {
	readonly side: Side;
	readonly path: string;
	readonly size: number;
	readonly sha256: string;
};
export type Skip = {
	readonly side: Side;
	readonly path: string;
	readonly reason: string;
};
/** A copied file with its bytes, read once. */
type Source = Entry & { readonly bytes: Buffer };
export type Collected = {
	readonly files: readonly Source[];
	readonly skipped: readonly Skip[];
};

/** The linked worktree's top level, git dir and common git dir, `/`-separated. */
export type Worktree = {
	readonly top: string;
	readonly gitDir: string;
	readonly common: string;
};

/** A file on disk to read: its side, where it is (`abs`), the path shown for it
    (repo-relative on the worktree side, `odin/...` on the git-dir side) and its size. */
type Found = {
	readonly side: Side;
	readonly abs: string;
	readonly path: string;
	readonly size: number;
};

/** The files to read and what was skipped without reading. */
export type Listed = {
	readonly found: readonly Found[];
	readonly skipped: readonly Skip[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The bytes of `found`; a failed read is a thrown broken detail. */
const readBytes = (found: Found): Buffer => {
	try {
		return readFileSync(found.abs);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | null)?.code;
		throw new Error(
			code === "ENOENT"
				? `preserve: ${found.path} vanished while it was read`
				: `preserve: cannot read ${found.path}: ${messageOf(error)}`,
		);
	}
};

const sha256 = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

/** `found` read and judged by content: copied, or skipped as a secret or as binary. */
const judged = (found: Found): Source | Skip => {
	const { side, path } = found;
	const bytes = readBytes(found);
	const reason = contentSkip(bytes);
	if (reason !== null) return { side, path, reason };
	return { side, path, size: bytes.length, sha256: sha256(bytes), bytes };
};

/** Whether `path` under `.odin/` is one to copy: what git lists there as untracked,
    or, once the worktree's `.git` file is gone (a removal stopped part way), every
    file that remains, since git no longer answers for the path. */
const untrackedOdin = (wt: Worktree): ((path: string) => boolean) => {
	if (!existsSync(join(wt.top, ".git"))) return () => true;
	const run = runGit(wt.top, ["ls-files", "-z", "--others", "--", ".odin"]);
	if (!run.ok)
		throw new Error(`preserve: git ls-files failed: ${gitProblem(run)}`);
	const listed = run.stdout.split("\0").filter(Boolean);
	const nested = listed.find((path) => path.endsWith("/"));
	if (nested !== undefined)
		throw new Error(
			`preserve: ${nested} is a nested repository; its files are not listed`,
		);
	const untracked = new Set(listed);
	return (path) => untracked.has(path);
};

/** The walk of `start` under `root`; a folder that cannot be read is thrown broken. */
const walked = (root: string, start: string): Walk => {
	try {
		return walkTree(root, start);
	} catch (error) {
		throw new Error(`preserve: cannot walk ${start}: ${messageOf(error)}`);
	}
};

/** One side's walk, kept to the paths `keep` allows: files found or skipped by name,
    links skipped; anything else is thrown broken. */
const sideOf = (
	side: Side,
	where: { readonly root: string; readonly walk: Walk },
	keep: (path: string) => boolean,
): Listed => {
	const other = where.walk.others.find(keep);
	if (other !== undefined)
		throw new Error(`preserve: ${other} is not a regular file`);
	const found: Found[] = [];
	const skipped: Skip[] = where.walk.links.map((path) => ({
		side,
		path,
		reason: "link",
	}));
	for (const path of where.walk.files.filter(keep)) {
		const kind = secretPathKind(path);
		if (kind !== null) skipped.push({ side, path, reason: `secret: ${kind}` });
		else {
			const abs = join(where.root, ...path.split("/"));
			found.push({ side, abs, path, size: lstatSync(abs).size });
		}
	}
	return { found, skipped };
};

const order = (a: { side: Side; path: string }, b: typeof a): number =>
	a.side === b.side
		? a.path < b.path
			? -1
			: Number(a.path > b.path)
		: a.side < b.side
			? -1
			: 1;

/** Both sides of `wt`, named with their sizes, nothing read yet. */
export const listSources = (wt: Worktree): Listed => {
	const untracked = untrackedOdin(wt);
	const sides = [
		sideOf(
			"git-dir",
			{ root: wt.gitDir, walk: walked(wt.gitDir, "odin") },
			() => true,
		),
		sideOf(
			"worktree",
			{ root: wt.top, walk: walked(wt.top, ".odin") },
			untracked,
		),
	];
	return {
		found: sides.flatMap((s) => s.found).sort(order),
		skipped: sides.flatMap((s) => s.skipped).sort(order),
	};
};

const isSkip = (entry: Source | Skip): entry is Skip => "reason" in entry;

/** Each listed file read and judged once, sorted by side then path. */
export const readSources = (listed: Listed): Collected => {
	const judgedAll = listed.found.map(judged);
	return {
		files: judgedAll.filter((e): e is Source => !isSkip(e)).sort(order),
		skipped: [...listed.skipped, ...judgedAll.filter(isSkip)].sort(order),
	};
};

/** Both sides of `wt`, listed, read and judged. */
export const collectSources = (wt: Worktree): Collected =>
	readSources(listSources(wt));

type Listing = {
	readonly files: readonly Entry[];
	readonly skipped: readonly Skip[];
};

/** Each named path of a listing with what it holds: its size and content, or why it
    was skipped. */
const keyed = (listing: Listing): Map<string, string> =>
	new Map([
		...listing.files.map(
			(e) => [`${e.side}:${e.path}`, `${e.size}:${e.sha256}`] as const,
		),
		...listing.skipped.map(
			(s) => [`${s.side}:${s.path}`, `skipped:${s.reason}`] as const,
		),
	]);

/** The first path (`<side>:<path>`, sorted) the two listings disagree on, or null when
    they name the same files with the same content and the same skips. */
export const differingPath = (a: Listing, b: Listing): string | null => {
	const left = keyed(a);
	const right = keyed(b);
	const names = [...new Set([...left.keys(), ...right.keys()])].sort();
	return names.find((name) => left.get(name) !== right.get(name)) ?? null;
};
