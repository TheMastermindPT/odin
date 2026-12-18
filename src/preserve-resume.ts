// preserve-resume.ts: the removal marker of `odin preserve --remove` (preserve.ts).
// It says only that a removal was started and not finished; it never skips a step.
//
// Right before the delete starts, the store gets `removing.json`: `{ schema, worktree,
// git_dir, common, snapshot, git_dir_id }`. It is cleared once git has pruned the
// worktree. While it is there, a run on the same path:
//
//   - finds the worktree from it when the `.git` file is already gone (git no longer
//     answers for the path), and walks what remains of `.odin/` directly
//   - still lists, copies and reads back every source, runs git's refusal checks
//     while the `.git` file exists (a tracked file the stopped delete removed is not a
//     change), then deletes the same link-safe way and prunes
//   - without `--remove`, preserves and says a removal is unfinished
//
// The git dir gets a file holding the marker's random id, deleted last (preserve-remove.ts).
// So what a stopped removal left is known by it, or by a git dir already empty or gone. Any
// other git dir, or a `.git` file that points elsewhere, is another worktree made since
// (git reuses a free name, and a disk may reuse a folder's inode). The marker is then
// stale: it is cleared, and nothing of the other worktree is touched.
//
// Importable: markRemoval, clearRemoval, removalOf, Removing, ID_FILE.

import { randomBytes } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { Worktree } from "./preserve-sources.ts";
import type { Store } from "./preserve-store.ts";

/** An interrupted removal: the worktree and the snapshot its evidence is in. */
export type Removing = { readonly wt: Worktree; readonly snapshot: string };

const markerOf = (store: Store): string => `${store.root}/removing.json`;

/** The name of the id file in a git dir; its delete leaves this one for last. */
export const ID_FILE = "odin-removing";

/** The file in a git dir that ties it to the marker of its removal. */
const idFileOf = (gitDir: string): string => `${gitDir}/${ID_FILE}`;

/** The id the git dir holds, written first when it has none; a re-run keeps the old one,
    so its marker still matches if it stops between the two writes. */
const tiedId = (gitDir: string): string => {
	const file = idFileOf(gitDir);
	if (existsSync(file)) return readFileSync(file, "utf-8");
	const id = randomBytes(8).toString("hex");
	if (existsSync(gitDir)) writeFileSync(file, id);
	return id;
};

/** True when `top` has a `.git` file that names another git dir than `gitDir`. */
const pointsElsewhere = (top: string, gitDir: string): boolean => {
	const file = `${top}/.git`;
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (stat === undefined) return false;
	// A folder is a clone's own git dir, never a linked worktree's `.git` file.
	if (!stat.isFile()) return true;
	const [, named = ""] =
		/^gitdir: (.+?)\s*$/m.exec(readFileSync(file, "utf-8")) ?? [];
	return realPosix(resolve(top, named)) !== realPosix(gitDir);
};

/** True when the git dir or the `.git` file belongs to a worktree made since the removal
    that `id` marks. */
const isAnother = (top: string, gitDir: string, id: string): boolean => {
	if (pointsElsewhere(top, gitDir)) return true;
	if (!existsSync(gitDir) || readdirSync(gitDir).length === 0) return false;
	const file = idFileOf(gitDir);
	return !existsSync(file) || readFileSync(file, "utf-8") !== id;
};

/** Writes the marker of a removal about to start, through a temp file and a rename. */
export const markRemoval = (store: Store, removing: Removing): void => {
	mkdirSync(store.root, { recursive: true });
	const path = markerOf(store);
	const temp = `${path}.tmp-${process.pid}-${randomBytes(2).toString("hex")}`;
	const id = tiedId(removing.wt.gitDir);
	const marker = {
		schema: 1,
		worktree: removing.wt.top,
		git_dir: removing.wt.gitDir,
		common: removing.wt.common,
		snapshot: removing.snapshot,
		git_dir_id: id,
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
	if (isAnother(worktree as string, git_dir as string, git_dir_id)) {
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
