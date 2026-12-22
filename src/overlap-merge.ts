// overlap-merge.ts: the trial merge of two branch tips, `git merge-tree --write-tree`
// (git 2.38 and later). It writes no file of any worktree: only objects into the
// repository's store, which nothing points to. Exit 0 is a clean merge, exit 1 a merge
// with conflicts, whose files follow the tree's id (`--name-only`). Anything else, such
// as a git too old for `--write-tree`, is "trial merge not available", never clean.
//
// Importable: trialMerge, mergeOf.

import type { GitRun } from "./git.ts";
import { gitProblem } from "./git.ts";
import type { Merge } from "./overlap-kinds.ts";
import { readGit } from "./status-git.ts";

/** What the run of `git merge-tree --write-tree --name-only` says. */
export const mergeOf = (run: GitRun): Merge => {
	if (run.status === 0) return { status: "clean", files: [], why: null };
	if (run.status !== 1)
		return {
			status: "not-available",
			files: [],
			why: `trial merge not available: ${gitProblem(run)}`,
		};
	const [, ...rest] = run.stdout.split("\n");
	const end = rest.indexOf("");
	const files = (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);
	return { status: "conflict", files: [...new Set(files)].sort(), why: null };
};

const NO_TIP: Merge = {
	status: "not-available",
	files: [],
	why: "trial merge not available: a worktree has no branch commit",
};

/** The trial merge of `one` and `two` (commits or branch names), read in `root`. */
export const trialMerge = (
	root: string,
	one: string | null,
	two: string | null,
): Merge => {
	if (one === null || two === null) return NO_TIP;
	return mergeOf(
		readGit(root, [
			"merge-tree",
			"--write-tree",
			"--name-only",
			"--no-messages",
			one,
			two,
		]),
	);
};
