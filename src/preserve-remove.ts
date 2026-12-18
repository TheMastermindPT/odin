// preserve-remove.ts: how `odin preserve --remove` (preserve.ts) removes a linked
// worktree once its evidence is copied and read back. No folder that might hold a link
// is ever handed to a recursive delete, git's or Node's: Odin deletes the tree itself.
//
//   refusalOf     the refusals git would give, checked before anything is deleted (and
//                 again right before the delete): a lock (`<git-dir>/locked`), a
//                 submodule (a gitlink in the index or `<git-dir>/modules`), modified or
//                 untracked files (`git status --porcelain --ignore-submodules=none`)
//   deleteWorktree
//                 deletes the worktree folder, then its git dir, with preserve-walk.ts
//                 deleteTree (a link removed itself, a file unlinked, an emptied folder
//                 rmdir'd, never following a link), then runs `git worktree prune` so
//                 git drops any record left
//
// A link made in a folder the walk already emptied leaves that folder not empty: the
// delete stops there, broken, naming what remains; nothing is retried or followed. A
// failed prune is broken too; the evidence is already preserved by then.
//
// Importable: refusalOf, deleteWorktree, Removal.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitProblem, runGit } from "./git.ts";
import type { Worktree } from "./preserve-sources.ts";
import { deleteTree } from "./preserve-walk.ts";

/** The outcome: removed, with the links removed itself on the way (worktree paths,
    and git-dir ones as `<git-dir>/...`), or why not. */
export type Removal =
	| { readonly removed: true; readonly links: readonly string[] }
	| { readonly removed: false; readonly why: string };

const GITLINK_MODE = "160000";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** True when the index holds a gitlink (a submodule); a failed listing is thrown. */
const hasGitlink = (wt: Worktree): boolean => {
	const run = runGit(wt.top, ["ls-files", "-s", "-z"]);
	if (!run.ok) throw new Error(`git ls-files failed: ${gitProblem(run)}`);
	return run.stdout
		.split("\0")
		.some((line) => line.startsWith(`${GITLINK_MODE} `));
};

/** Why git would refuse to remove `wt`, or null; a git call that fails is a reason. */
export const refusalOf = (wt: Worktree): string | null => {
	if (existsSync(join(wt.gitDir, "locked"))) return "the worktree is locked";
	try {
		if (hasGitlink(wt) || existsSync(join(wt.gitDir, "modules")))
			return "working trees containing submodules cannot be removed";
	} catch (error) {
		return messageOf(error);
	}
	const status = runGit(wt.top, [
		"status",
		"--porcelain",
		"--ignore-submodules=none",
	]);
	if (!status.ok) return `git status failed: ${gitProblem(status)}`;
	if (status.stdout.trim() !== "")
		return "the worktree has modified or untracked files";
	return null;
};

/** Deletes `wt` and its git dir as the header says, then prunes git's record from
    `cwd`; never throws. `beforeRmdir` is the test seam deleteTree runs. */
export const deleteWorktree = (
	wt: Worktree,
	at: { readonly cwd: string; readonly beforeRmdir?: (rel: string) => void },
): Removal => {
	const links: string[] = [];
	try {
		links.push(...deleteTree(wt.top, at.beforeRmdir));
	} catch (error) {
		return {
			removed: false,
			why: `the worktree was only partly deleted (${messageOf(error)}); nothing was followed; what remains is under ${wt.top}`,
		};
	}
	try {
		links.push(...deleteTree(wt.gitDir).map((path) => `<git-dir>/${path}`));
	} catch (error) {
		return {
			removed: false,
			why: `the worktree is deleted but its git record was only partly deleted (${messageOf(error)}); nothing was followed; what remains is under ${wt.gitDir}`,
		};
	}
	const prune = runGit(at.cwd, ["worktree", "prune"]);
	if (!prune.ok)
		return {
			removed: false,
			why: `the worktree is deleted but git worktree prune failed: ${gitProblem(prune)}`,
		};
	return { removed: true, links };
};
