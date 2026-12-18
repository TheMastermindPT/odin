// preserve-remove.ts: how `odin preserve --remove` (preserve.ts) removes a linked
// worktree once its evidence is copied and read back. No folder that might hold a link
// is ever handed to a recursive delete, git's or Node's: Odin deletes the tree itself.
//
//   refusalOf     the refusals git would give, checked before anything is deleted (and
//                 again right before the delete): a lock (`<git-dir>/locked`), a
//                 submodule (a gitlink in the index or `<git-dir>/modules`), modified or
//                 untracked files (`git status --porcelain --ignore-submodules=none`;
//                 once a removal was started, a tracked file it deleted is not one).
//                 With the `.git` file gone only the lock can be checked
//   arrivedOf     with the `.git` file gone, every entry outside `.odin/` that remains:
//                 it arrived after the removal started (`.git` is deleted last), so
//                 the removal is refused, naming them
//   deleteWorktree
//                 deletes the worktree folder, then its git dir. In the worktree
//                 `.odin`, then the top `.gitignore`, then the `.git` file go last, and
//                 in every folder its `.gitignore` goes after the rest: a stopped
//                 delete leaves the evidence, git's link to the worktree, and every
//                 ignore rule for what remains, so a re-run sees no file turn untracked.
//                 Each part is skipped once gone. Both go through preserve-walk.ts
//                 deleteTree (a link removed itself, a file unlinked, an emptied folder
//                 rmdir'd, never following a link), then `git worktree prune` runs so
//                 git drops any record left
//
// A link made in a folder the walk already emptied leaves that folder not empty: the
// delete stops there, broken, naming what remains; nothing is retried or followed. A
// failed prune is broken too; the evidence is already preserved by then.
//
// Importable: refusalOf, arrivedOf, deleteWorktree, Removal.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitProblem, runGit } from "./git.ts";
import { ID_FILE } from "./preserve-resume.ts";
import type { Worktree } from "./preserve-sources.ts";
import { deleteTree, walkTree } from "./preserve-walk.ts";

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

/** The worktree status lines git reports; once a removal was started (`started`), a
    tracked file it already deleted (` D <path>`, unchanged in the index) is not one:
    its content is in a commit. */
const changedLines = (wt: Worktree, started: boolean): string[] => {
	const status = runGit(wt.top, [
		"status",
		"--porcelain",
		"--ignore-submodules=none",
	]);
	if (!status.ok) throw new Error(`git status failed: ${gitProblem(status)}`);
	return status.stdout
		.split("\n")
		.filter((line) => line !== "" && !(started && line.startsWith(" D ")));
};

/** The refusals only git can answer for `wt`: a submodule, or changed files. */
const gitRefusal = (wt: Worktree, started: boolean): string | null => {
	if (hasGitlink(wt) || existsSync(join(wt.gitDir, "modules")))
		return "working trees containing submodules cannot be removed";
	return changedLines(wt, started).length > 0
		? "the worktree has modified or untracked files"
		: null;
};

/** Why git would refuse to remove `wt`, or null; a git call that fails is a reason.
    Once the worktree's `.git` file is gone git no longer answers for the path, so
    only the lock is checked. */
export const refusalOf = (wt: Worktree, started: boolean): string | null => {
	if (existsSync(join(wt.gitDir, "locked"))) return "the worktree is locked";
	if (!existsSync(join(wt.top, ".git"))) return null;
	try {
		return gitRefusal(wt, started);
	} catch (error) {
		return messageOf(error);
	}
};

/** The entries outside `.odin/` that remain in `wt` once its `.git` file is gone, or
    none while it exists. The delete leaves `.git` for last, so by then every other
    entry was already deleted: a file, link or other entry there now (an empty folder
    holds nothing) arrived after the removal started, and must not be deleted. */
export const arrivedOf = (wt: Worktree): string[] => {
	if (!existsSync(wt.top) || existsSync(join(wt.top, ".git"))) return [];
	const walk = walkTree(wt.top);
	return [...walk.files, ...walk.links, ...walk.others]
		.filter((path) => path !== ".odin" && !path.startsWith(".odin/"))
		.sort();
};

/** Which side a delete step is on, for the test seam. */
type Side = "worktree" | "git-dir";

/** Where a removal runs: the folder git prunes from, and the test seam run right before
    each rmdir. */
export type RemoveAt = {
	readonly cwd: string;
	readonly beforeRmdir?: ((rel: string, side: Side) => void) | undefined;
};

/** The seam for one side, or undefined. */
const seamOf = (at: RemoveAt, side: Side) =>
	at.beforeRmdir === undefined
		? undefined
		: (rel: string) => at.beforeRmdir?.(rel, side);

/** Deletes `wt` (its `.git` file last) and then its git dir as the header says, each
    only when it is still there, then prunes git's record from `cwd`; never throws.
    Running it again on what a stopped run left finishes the job. */
export const deleteWorktree = (wt: Worktree, at: RemoveAt): Removal => {
	const links: string[] = [];
	try {
		if (existsSync(wt.top))
			links.push(
				...deleteTree(wt.top, {
					beforeRmdir: seamOf(at, "worktree"),
					last: [".odin", ".gitignore", ".git"],
					lastInEach: ".gitignore",
				}),
			);
	} catch (error) {
		return {
			removed: false,
			why: `the worktree was only partly deleted (${messageOf(error)}); nothing was followed; what remains is under ${wt.top}; run the same command again to finish`,
		};
	}
	try {
		if (existsSync(wt.gitDir))
			links.push(
				...deleteTree(wt.gitDir, {
					beforeRmdir: seamOf(at, "git-dir"),
					last: [ID_FILE],
				}).map((path) => `<git-dir>/${path}`),
			);
	} catch (error) {
		return {
			removed: false,
			why: `the worktree is deleted but its git record was only partly deleted (${messageOf(error)}); nothing was followed; what remains is under ${wt.gitDir}; run the same command again to finish`,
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
