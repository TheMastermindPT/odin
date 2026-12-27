// run-trial-end.ts: how a trial slice (run-trial.ts) ends. `odin run` looks at its start
// (settleTrial), and the answer to its question may drop it (dropTrial):
//   approved              the feature's branch moves forward to the trial's commit and the
//                         trial branch goes. Commit and contract are the same, so its
//                         proofs and reviews count; a changed behaviour changes the
//                         contract's hash, and they are owed again. No file is touched;
//   approved, but old     the feature's branch got commits since. The trial is put on them
//                         first, with new commits, so every proof and review is owed again.
//                         The branch as it was read stays until the new one is accepted.
//                         When both sides changed the same lines, the slice is built anew on
//                         the feature's branch, and the old work stays on the trial's;
//   dropped               the feature's branch is checked out again, and the trial's and
//                         those that stand on it are deleted. The answer names the commits.
//                         One that holds a commit of the developer gets another name
//                         instead (trial-commits.ts);
//   its branch is gone    the slice file names the feature's branch again.
// Of trials that stand on each other only the lowest is moved or rebased; the next one is
// then on the feature's branch, and has its turn once it is approved.
// Nothing here runs over uncommitted files or changes a branch that another worktree has
// checked out.
//
// Importable: settleTrial, dropTrial.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { writeBranch } from "./build-branch.ts";
import { type GitRun, gitProblem, runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { isApproved, stoodCommit } from "./status-artifacts.ts";
import { readRepo } from "./status-git.ts";
import {
	isBranch,
	isOldTrial,
	must,
	placesIn,
	refuseUncommitted,
	startOf,
	type Trial,
	type TrialPlace,
	trialName,
	trialsIn,
} from "./trial-branch.ts";
import { handMade, keptName } from "./trial-commits.ts";

/** Throws when another worktree has `name` checked out: git would refuse later, or that
    worktree's files would no longer be those of its branch. */
const refuseElsewhere = ({ root }: Trial, name: string, what: string): void => {
	const own = realPosix(root);
	const other = listWorktrees(root).find(
		({ branch, path }) => branch === name && realPosix(path) !== own,
	);
	if (other !== undefined)
		throw new Stopped(
			`${what}: ${name} is checked out in ${other.path}. Switch that worktree to another branch, then do this again; nothing was changed`,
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

/** Ends a rebase that git stopped, and goes back to `branch`. Throws a Stopped with git's
    reason unless both sides changed the same lines: only that is a conflict, and any other
    refusal, as of a hook, says nothing of the work. */
const undoRebase = ({ root, slice, branch }: Trial, run: GitRun): void => {
	const unmerged = ["diff", "--name-only", "--diff-filter=U"];
	const isConflict = runGit(root, unmerged).stdout.trim() !== "";
	runGit(root, ["rebase", "--abort"]);
	const what = `cannot go back to ${branch}`;
	must(root, what, ["switch", "--quiet", branch]);
	if (!isConflict)
		throw new Stopped(
			`the approved trial of ${slice.id} could not be rebased: ${gitProblem(run)}; nothing was changed. Settle that, then run odin run again`,
		);
};

/** Puts an approved trial on the commits that the feature's branch got since. */
const putOn = (at: Trial): readonly string[] => {
	const { root, slice, trial, home, file } = at;
	const { id } = slice;
	refuseUncommitted(root, `cannot put the trial of ${id} on ${home}`);
	const start = startOf(at);
	const kept = beforeName(trial);
	// One that is there already is the older work, which was read.
	const isNew = !isBranch(root, kept);
	if (isNew) must(root, `cannot keep ${trial}`, ["branch", kept, trial]);
	const run = runGit(root, [
		...["rebase", "--quiet", "--onto", home, start, trial],
	]);
	if (run.ok)
		return [
			`the approved trial of ${id} was built on an old commit, so it was put on ${home} as it is now: all its proofs are owed again. The work as it was stays on ${kept} until you accept ${id}`,
			move(at),
		];
	if (isNew)
		must(root, `cannot remove ${kept}`, ["branch", "--quiet", "-D", kept]);
	undoRebase(at, run);
	must(root, `cannot go back to ${home}`, ["switch", "--quiet", home]);
	writeBranch(file, home);
	return [
		`the approved trial of ${id} does not go onto ${home} as it is now, so ${id} is built anew there; the old work stays on ${trial}`,
	];
};

const settled = (at: Trial): readonly string[] => {
	const { root, slice, trial, home, base, file } = at;
	if (!isBranch(root, trial)) {
		writeBranch(file, home);
		return [`${trial} is gone, so ${slice.id} belongs to ${home} again`];
	}
	// Its file never named the branch, or no more: a call was cut off in between.
	if (slice.build_branch !== trial) {
		writeBranch(file, trial);
		return [`${trial} holds work on ${slice.id}, so its file names it again`];
	}
	// One that stands on another trial waits until that one is the feature's.
	const isReady = isApproved(slice.approval) && base === home;
	return isReady ? ended(at) : [];
};

/** Puts an approved trial on the feature's branch, when a branch of the feature is checked
    out. */
const ended = (at: Trial): readonly string[] => {
	const { root, slice, trial, home, branch } = at;
	const isOnStack = trialsIn(root).some((other) => other.trial === branch);
	if (!isOnStack && branch !== home) return [];
	const what = `cannot move the approved trial of ${slice.id}`;
	refuseElsewhere(at, home, what);
	if (branch === home || branch === trial)
		return isOldTrial(at) ? putOn(at) : [move(at)];
	// A trial that stands on this one is checked out.
	refuseElsewhere(at, trial, what);
	refuseUncommitted(root, what);
	must(root, what, ["switch", "--quiet", trial]);
	return ended({ ...at, branch: trial });
};

const trialOf = (root: AbsPath, id: string): Trial | undefined =>
	trialsIn(root).find(({ slice }) => slice.id === id);

/** Ends the trials of the feature in the worktree at `root` whose contract is approved by
    now, or whose branch is gone, the lowest first; a line for each thing done. Throws a
    Stopped when one cannot be. */
export const settleTrial = (root: AbsPath): readonly string[] => [
	// Looked up anew each time: one that was moved changes what the next one stands on.
	...trialsIn(root).flatMap(({ slice }) => {
		const at = trialOf(root, slice.id);
		return at === undefined ? [] : settled(at);
	}),
	...placesIn(root).flatMap((place) => withoutKept(root, place)),
];

/** The branch that keeps an approved trial as it was before it was rebased. */
const beforeName = (trial: string): string => `${trial}.before`;

/** Removes the kept branch of a slice that the developer accepted since. */
const withoutKept = (
	root: AbsPath,
	{ slug, slice }: TrialPlace,
): readonly string[] => {
	const kept = beforeName(trialName(slug, slice.id));
	if (stoodCommit(slice) === null || !isBranch(root, kept)) return [];
	must(root, `cannot remove ${kept}`, ["branch", "--quiet", "-D", kept]);
	return [`${slice.id} is accepted, so ${kept} is removed`];
};

/** The trial of the slice `id` and those that stand on it, the highest first. */
const stackFrom = (root: AbsPath, id: string): readonly Trial[] => {
	const stack: Trial[] = [];
	for (const at of trialsIn(root)) {
		const isOn = stack.some(({ trial }) => trial === at.base);
		if (isOn || at.slice.id === id) stack.unshift(at);
	}
	return stack;
};

/** Drops the trial of the slice `id`, and those that stand on it, which are nothing
    without it: what was done, in words. */
export const dropTrial = (root: AbsPath, id: string): string => {
	const stack = stackFrom(root, id);
	const [top] = stack;
	if (top === undefined) throw new Stopped(`${id} has no trial in ${root}`);
	const { home, branch } = top;
	const what = `cannot drop the trial of ${id}`;
	for (const at of stack) refuseElsewhere(at, at.trial, what);
	if (stack.some(({ trial }) => trial === branch)) {
		refuseUncommitted(root, what);
		must(root, what, ["switch", "--quiet", home]);
	}
	const said = stack.map((at) => {
		// The branch goes first: cut off here, the file names one that is gone, which the
		// next run puts right (settled).
		const gone = withoutBranch(at, what);
		writeBranch(at.file, home);
		return `the trial of ${at.slice.id} is dropped: ${gone}, and ${at.slice.id} belongs to ${home} again`;
	});
	return said.join("; ");
};

/** Deletes the branch of the trial, or gives it another name when it holds a commit that no
    session is known to have made, or when nobody can tell: what was done, in words. */
const withoutBranch = (at: Trial, what: string): string => {
	const { root, slug: feature, trial, base } = at;
	const { commonDir } = readRepo(root);
	const own = handMade({ commonDir, root, feature, trial, base });
	const sha = must(root, what, ["rev-parse", "--short=7", trial]);
	if (own?.length === 0) {
		must(root, what, ["branch", "--quiet", "-D", trial]);
		return `${trial} is deleted (its last commit was ${sha})`;
	}
	const kept = keptName(root, trial);
	must(root, what, ["branch", "-m", trial, kept]);
	return own === null
		? `its work stays on ${kept}, since nobody can tell whether a commit there is yours`
		: `its work stays on ${kept}, since no session is known to have made ${own.join("; ")}`;
};
