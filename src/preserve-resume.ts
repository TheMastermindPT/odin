// preserve-resume.ts: how an `odin preserve --remove` stopped part way (a busy file, a
// link made in an emptied folder) is finished by running the same command again.
//
// Right before the delete starts, the store gets `removing.json`: `{ schema, worktree,
// git_dir, snapshot }`, the worktree's paths and the snapshot that holds its evidence.
// It is cleared once git has pruned the worktree. While it is there:
//
//   - a run with `--remove` reads the named snapshot, reads every copy it names back
//     (a damaged one is broken, and nothing more is deleted), refuses a locked worktree,
//     then goes on with the same link-safe delete and `git worktree prune`
//     (preserve-remove.ts); the worktree's own files are not compared again, since the
//     stopped run already deleted some of them
//   - a run without `--remove` is broken: it says how to finish the removal
//   - a marker whose git dir is now a different folder (a new worktree at the same
//     path) is stale and cleared, so the new worktree is preserved afresh
//   - when the worktree's `.git` file is already gone (the stop came while deleting the
//     git record), git no longer answers for the path: the marker found by the path's
//     id stands in, and the output says what remained was deleted and pruned
//
// Importable: markRemoval, clearRemoval, removalOf, readSnapshot, Removing.

import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import type { Worktree } from "./preserve-sources.ts";
import { parseSnapshot, type Snapshot, type Store } from "./preserve-store.ts";

/** An interrupted removal: the worktree and the snapshot its evidence is in. */
export type Removing = { readonly wt: Worktree; readonly snapshot: string };

const markerOf = (store: Store): string => `${store.root}/removing.json`;

/** The identity of the folder at `path` (device and inode), or "" once it is gone. */
const idOf = (path: string): string => {
	try {
		const { dev, ino } = statSync(path, { bigint: true });
		return `${dev}:${ino}`;
	} catch {
		return "";
	}
};

/** Writes the marker of a removal about to start, through a temp file and a rename. */
export const markRemoval = (store: Store, removing: Removing): void => {
	mkdirSync(store.root, { recursive: true });
	const path = markerOf(store);
	const temp = `${path}.tmp-${process.pid}-${randomBytes(2).toString("hex")}`;
	const marker = {
		schema: 1,
		worktree: removing.wt.top,
		git_dir: removing.wt.gitDir,
		common: removing.wt.common,
		snapshot: removing.snapshot,
		git_dir_id: idOf(removing.wt.gitDir),
	};
	writeFileSync(temp, `${JSON.stringify(marker, null, "\t")}\n`);
	renameSync(temp, path);
};

/** Clears the marker once the worktree is gone. */
export const clearRemoval = (store: Store): void =>
	rmSync(markerOf(store), { force: true });

const isText = (value: unknown): value is string =>
	typeof value === "string" && value !== "";

/** The interrupted removal the store records, or null; a marker that cannot be read
    whole is a thrown broken detail. A marker whose git dir is now another folder (the
    worktree was removed another way and a new one made at the same path) is stale: it
    is cleared and null returned, so the new worktree is preserved afresh. */
export const removalOf = (store: Store): Removing | null => {
	const path = markerOf(store);
	if (!existsSync(path)) return null;
	let value: Record<string, unknown>;
	try {
		value = JSON.parse(readFileSync(path, "utf-8"));
	} catch {
		value = {};
	}
	const { worktree, git_dir, common, snapshot, git_dir_id } = value;
	if (
		![worktree, git_dir, common, snapshot].every(isText) ||
		typeof git_dir_id !== "string"
	)
		throw new Error(
			`preserve: the removal marker ${path} is unreadable; a person must look at it`,
		);
	const now = idOf(git_dir as string);
	if (now !== "" && now !== git_dir_id) {
		clearRemoval(store);
		return null;
	}
	return {
		wt: {
			top: worktree as string,
			gitDir: git_dir as string,
			common: common as string,
		},
		snapshot: snapshot as string,
	};
};

/** The snapshot `name` of `store`; one missing or not whole is a thrown broken
    detail. */
export const readSnapshot = (store: Store, name: string): Snapshot => {
	const path = `${store.snapshots}/${name}`;
	const snapshot = existsSync(path)
		? parseSnapshot(readFileSync(path, "utf-8"))
		: null;
	if (snapshot === null)
		throw new Error(
			`preserve: the snapshot ${name} an interrupted removal names cannot be read`,
		);
	return snapshot;
};
