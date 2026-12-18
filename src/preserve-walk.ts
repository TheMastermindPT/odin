// preserve-walk.ts: the lstat walk `odin preserve` (preserve.ts) trusts instead of
// git's listing wherever a link matters: git's listing can name files behind a link,
// and names nothing behind one whose target holds only empty folders. So:
//
//   walkTree     every entry under a folder, by directory entry type (a Windows
//                junction is a symbolic link there), never descending into a link
//   unlinkEach   removes each link itself, never its target: unlinkSync, which on
//                Windows removes a directory junction and on POSIX a symlink; rmdirSync
//                when unlink is refused for a directory link
//
// A walk that cannot read a folder throws; the caller turns that into broken.
//
// Importable: walkTree, unlinkEach, Walk.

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

/** Removes each link of `links` (absolute paths) itself, in order; the first that
    cannot be removed stops the rest and is returned with why, else null. */
export const unlinkEach = (links: readonly string[]): string | null => {
	for (const abs of links) {
		try {
			unlinkOne(abs);
		} catch (error) {
			return `${abs}: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
	return null;
};
