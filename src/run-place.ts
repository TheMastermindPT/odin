// run-place.ts: which worktree a turn of `odin run` ran in. Its path alone does not say: a
// worktree can be removed and another one made at the same path, and the run log
// (run-log.ts) goes by the path. So the first run in a worktree leaves a random id in its
// git dir, which goes when the worktree is removed, and each turn is logged with that id.
//
// Importable: gitDirOf, placeIn, madePlace.

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Stopped } from "./run-step.ts";
import { readGit } from "./status-git.ts";

const ID_FILE = "odin-run-worktree";

/** The git dir of the worktree at `path`; throws a Stopped when git does not say. */
export const gitDirOf = (path: string): string => {
	const args = ["rev-parse", "--path-format=absolute", "--git-dir"];
	const { status, stdout } = readGit(path, args);
	if (status === 0) return stdout.trim();
	throw new Stopped(`git cannot read the worktree ${path}`);
};

/** The id of the worktree with `gitDir`, or null when no run left one there. */
export const placeIn = (gitDir: string): string | null => {
	try {
		return readFileSync(join(gitDir, ID_FILE), "utf-8").trim();
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT") return null;
		throw new Stopped(`cannot read ${join(gitDir, ID_FILE)} (${code})`);
	}
};

/** The id of the worktree with `gitDir`, made when there is none. */
export const madePlace = (gitDir: string): string => {
	const found = placeIn(gitDir);
	if (found) return found;
	const id = randomUUID();
	writeFileSync(join(gitDir, ID_FILE), `${id}\n`);
	return id;
};
