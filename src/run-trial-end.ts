// run-trial-end.ts: how a trial slice (run-trial.ts) ends. `odin run` looks at its start
// (settleTrial), and the answer to its question may drop it (dropTrial):
//   approved              the feature's branch moves forward to the trial's commit and the
//                         trial branch goes. Commit and contract are the same, so its
//                         proofs and reviews count; a changed behaviour changes the
//                         contract's hash, and they are owed again. No file is touched;
//   approved, but old     the feature's branch got commits since. The trial is put on them
//                         first, with new commits, so every proof and review is owed again.
//                         When it does not go onto them, the slice is built anew on the
//                         feature's branch, and the old work stays on the trial's;
//   dropped               the feature's branch is checked out again and the trial's is
//                         deleted. The answer names the commit it stood at;
//   its branch is gone    the slice file names the feature's branch again.
// Nothing here runs over uncommitted files or changes a branch that another worktree has
// checked out.
//
// Importable: settleTrial, dropTrial.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { isApproved } from "./status-artifacts.ts";
import {
	isBranch,
	isOldTrial,
	must,
	refuseUncommitted,
	type Trial,
	trialsIn,
	writeBranch,
} from "./trial-branch.ts";

/** Refuses to move a branch that another worktree has checked out. */
const refuseElsewhere = ({ root, slice, home }: Trial): void => {
	const own = realPosix(root);
	const other = listWorktrees(root).find(
		({ branch, path }) => branch === home && realPosix(path) !== own,
	);
	if (other !== undefined)
		throw new Stopped(
			`${home} is checked out in ${other.path}, so the approved trial of ${slice.id} cannot move it: switch that worktree to another branch, then run odin run again`,
		);
};

/** Moves the feature's branch to the trial's commit. The files are those of that commit
    already, so only the refs change; done again after a cut, it ends the same. */
const move = ({ root, slice, trial, home, file }: Trial): string => {
	const what = `cannot move ${home} to the approved trial of ${slice.id}`;
	const head = must(root, what, ["symbolic-ref", "--short", "HEAD"]);
	if (head === trial) {
		const [tip, old] = [trial, home].map((name) =>
			must(root, what, ["rev-parse", "--verify", `refs/heads/${name}`]),
		) as [string, string];
		must(root, what, ["update-ref", `refs/heads/${home}`, tip, old]);
		must(root, what, ["symbolic-ref", "HEAD", `refs/heads/${home}`]);
	} else must(root, what, ["merge", "--quiet", "--ff-only", trial]);
	writeBranch(file, home);
	must(root, what, ["branch", "--quiet", "-d", trial]);
	return `the approved trial of ${slice.id} is now on ${home}`;
};

/** The commit of the feature's branch that the trial was made on. That branch may have been
    rewritten since, so git's log of it is asked first. */
const startOf = ({ root, slice, trial, home }: Trial): string => {
	const fork = runGit(root, ["merge-base", "--fork-point", home, trial]);
	const what = `cannot tell what the trial of ${slice.id} was built on`;
	return fork.ok
		? fork.stdout.trim()
		: must(root, what, ["merge-base", home, trial]);
};

/** Puts an approved trial on the commits that the feature's branch got since. */
const putOn = (at: Trial): readonly string[] => {
	const { root, slice, trial, home, file } = at;
	const { id } = slice;
	refuseUncommitted(root, `cannot put the trial of ${id} on ${home}`);
	const start = startOf(at);
	const rebase = ["rebase", "--quiet", "--onto", home, start, trial];
	if (runGit(root, rebase).ok)
		return [
			`the approved trial of ${id} was built on an old commit, so it was put on ${home} as it is now: all its proofs are owed again`,
			move(at),
		];
	runGit(root, ["rebase", "--abort"]);
	const what = `cannot go back to ${home}`;
	must(root, what, ["switch", "--quiet", home]);
	writeBranch(file, home);
	return [
		`the approved trial of ${id} does not go onto ${home} as it is now, so ${id} is built anew there; the old work stays on ${trial}`,
	];
};

const settled = (at: Trial): readonly string[] => {
	const { root, slice, trial, home, file, branch } = at;
	if (!isBranch(root, trial)) {
		writeBranch(file, home);
		return [`${trial} is gone, so ${slice.id} belongs to ${home} again`];
	}
	if (!isApproved(slice.approval) || ![trial, home].includes(branch)) return [];
	refuseElsewhere(at);
	return isOldTrial(root, at) ? putOn(at) : [move(at)];
};

/** Ends the trials of the feature in the worktree at `root` whose contract is approved by
    now, or whose branch is gone; a line for each thing done. Throws a Stopped when one
    cannot be. */
export const settleTrial = (root: AbsPath): readonly string[] =>
	trialsIn(root).flatMap(settled);

/** Drops the trial of the slice `id`: what was done, in words. */
export const dropTrial = (root: AbsPath, id: string): string => {
	const at = trialsIn(root).find(({ slice }) => slice.id === id);
	if (at === undefined) throw new Stopped(`${id} has no trial in ${root}`);
	const { trial, home, file, branch } = at;
	const what = `cannot drop the trial of ${id}`;
	const sha = must(root, what, ["rev-parse", "--short=7", trial]);
	if (branch === trial) {
		refuseUncommitted(root, what);
		must(root, what, ["switch", "--quiet", home]);
	}
	writeBranch(file, home);
	must(root, what, ["branch", "--quiet", "-D", trial]);
	return `the trial of ${id} is dropped: ${trial} is deleted (its last commit was ${sha}), and ${id} belongs to ${home} again`;
};
