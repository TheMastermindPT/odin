// run-branch.ts: puts the worktree on the branch of the slice that a step is for, before
// `odin run` starts it. That only matters beside a trial slice (run-trial.ts), whose branch
// may be checked out while the step is about the slice below it: its commits would land on
// the trial. With no trial, which branch is checked out is the developer's.
//
// Importable: goToBranch.

import type { AbsPath } from "./packet-types.ts";
import type { Plan } from "./run-step.ts";
import {
	isBranch,
	must,
	placeOf,
	refuseUncommitted,
	trialsIn,
} from "./trial-branch.ts";

/** The branch that the work of `plan` belongs on: that of its slice, else the feature's. */
const branchFor = (
	root: AbsPath,
	{ label, feature }: Plan,
	home: string,
): string => {
	const id = label.slice(`${feature ?? ""} `.length);
	const own = placeOf(root, id)?.slice.build_branch;
	return own !== undefined && isBranch(root, own) ? own : home;
};

/** Checks out the branch of the step `plan` in the worktree at `root`: what was done, or
    null for nothing. Throws a Stopped when it cannot. */
export const goToBranch = (root: AbsPath, plan: Plan): string | null => {
	const [trial] = trialsIn(root);
	if (trial === undefined) return null;
	const branch = branchFor(root, plan, trial.home);
	if (branch === trial.branch) return null;
	const what = `${plan.label} is worked on in ${branch}, which cannot be checked out`;
	refuseUncommitted(root, what);
	must(root, what, ["switch", "--quiet", branch]);
	return `checked out ${branch}, the branch of this work`;
};
