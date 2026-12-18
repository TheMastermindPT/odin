// preserve-walk.ts: the lstat walk `odin preserve` (preserve.ts) trusts instead of
// git's listing wherever a link matters: git's listing can name files behind a link,
// and names nothing behind one whose target holds only empty folders. So:
//
//   walkTree     every entry under a folder, by directory entry type (a Windows
//                junction is a symbolic link there), never descending into a link
//   deleteTree   deletes a folder tree itself, never through a link: each link removed
//                itself (unlinkSync, which on Windows removes a directory junction and
//                on POSIX a symlink; rmdirSync when unlink is refused for a directory
//                link), each file unlinked, each emptied folder rmdir'd
//
// A walk that cannot read a folder throws; the caller turns that into broken.
//
// Importable: walkTree, deleteTree, Walk.

import {
	type Dirent,
	lstatSync,
	readdirSync,
	rmdirSync,
	unlinkSync,
} from "node:fs";
import { join } from "node:path";

/** What a walk found, as `/`-separated paths under its root. */
export type Walk = {
	readonly files: readonly string[];
	readonly links: readonly string[];
	readonly others: readonly string[];
};

type Kind = "files" | "links" | "dirs" | "others";
type Typed = {
	isSymbolicLink(): boolean;
	isDirectory(): boolean;
	isFile(): boolean;
};

/** Which list an entry goes on; a link is never a folder here. */
const kindOf = (entry: Typed): Kind => {
	if (entry.isSymbolicLink()) return "links";
	if (entry.isDirectory()) return "dirs";
	return entry.isFile() ? "files" : "others";
};

/** A place under a walk's root, by its `/`-separated path ("" for the root). */
type Spot = { readonly root: string; readonly rel: string };

const absOf = ({ root, rel }: Spot): string =>
	rel === "" ? root : join(root, ...rel.split("/"));

const relOf = (spot: Spot, entry: Dirent): string =>
	spot.rel === "" ? entry.name : `${spot.rel}/${entry.name}`;

/** The entries of the folder at `spot`; a folder gone by then is empty. */
const entriesOf = (spot: Spot): Dirent[] => {
	try {
		return readdirSync(absOf(spot), { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return [];
		throw error;
	}
};

/** Every entry under `root`/`start` (`start` itself included when it is a folder),
    sorted, never entering a link. Nothing there is an empty walk. */
export const walkTree = (root: string, start = ""): Walk => {
	const found: Record<Kind, string[]> = {
		files: [],
		links: [],
		dirs: [],
		others: [],
	};
	const head = lstatSync(absOf({ root, rel: start }), {
		throwIfNoEntry: false,
	});
	if (head !== undefined) found[kindOf(head)].push(start);
	for (let rel = found.dirs.pop(); rel !== undefined; rel = found.dirs.pop()) {
		const spot = { root, rel };
		for (const entry of entriesOf(spot))
			found[kindOf(entry)].push(relOf(spot, entry));
	}
	return {
		files: found.files.sort(),
		links: found.links.sort(),
		others: found.others.sort(),
	};
};

const codeOf = (error: unknown): string | undefined =>
	(error as NodeJS.ErrnoException | null)?.code;

/** Removes the link at `abs` itself. */
const unlinkOne = (abs: string): void => {
	try {
		unlinkSync(abs);
	} catch (error) {
		const code = codeOf(error);
		if (code !== "EPERM" && code !== "EISDIR") throw error;
		rmdirSync(abs);
	}
};

/** Removes the entry at `spot` that was not a folder: a link itself, or a file. */
const removeLeaf = (spot: Spot, isLink: boolean): void => {
	if (isLink) unlinkOne(absOf(spot));
	else unlinkSync(absOf(spot));
};

/** Deletes the folder at `spot` and everything under it, in name order, depth first:
    each link itself (named in `links`), each file, then the emptied folder. A folder
    is looked at again with lstat right before it is read, so one turned into a link is
    unlinked, never entered. `beforeRmdir` (a test seam) runs right before each rmdir. */
const deleteFolder = (
	spot: Spot,
	at: {
		readonly links: string[];
		readonly beforeRmdir?: (rel: string) => void;
	},
): void => {
	if (lstatSync(absOf(spot)).isSymbolicLink()) {
		removeLeaf(spot, true);
		at.links.push(spot.rel);
		return;
	}
	const entries = readdirSync(absOf(spot), { withFileTypes: true }).sort(
		(a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)),
	);
	for (const entry of entries) {
		const child = { root: spot.root, rel: relOf(spot, entry) };
		const kind = kindOf(entry);
		if (kind === "dirs") deleteFolder(child, at);
		else removeLeaf(child, kind === "links");
		if (kind === "links") at.links.push(child.rel);
	}
	at.beforeRmdir?.(spot.rel);
	rmdirSync(absOf(spot));
};

/** Deletes the folder `root` and everything under it without ever following a link
    (no `rmSync({ recursive })`); the links it removed, as paths under `root`. The first
    entry that cannot be removed (a link made in an emptied folder leaves it not empty)
    stops the walk and is thrown: nothing is retried or followed. */
export const deleteTree = (
	root: string,
	beforeRmdir?: (rel: string) => void,
): string[] => {
	const links: string[] = [];
	deleteFolder(
		{ root, rel: "" },
		beforeRmdir === undefined ? { links } : { links, beforeRmdir },
	);
	return links;
};
