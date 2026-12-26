// trial-branch.ts: where a trial slice stands (run-trial.ts): its file, its own branch and
// the one of the feature, and the few git calls that opening and ending one share. The
// `build_branch` line of the slice file is all that names a trial, so whoever makes, moves
// or removes its branch writes that line too.
//
// Importable: TrialPlace, Trial, trialName, placesIn, placeOf, trialsIn, isBranch, hasWork,
// isOldTrial, noteStart, startOf, must, refuseUncommitted.

import { join } from "node:path";
import { gitProblem, runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { uncommittedIn } from "./run-uncommitted.ts";
import { type FeatureView, type SliceView, TRIAL } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

/** A slice of the feature on the branch checked out, and what is around it. */
export type TrialPlace = {
	readonly slug: string;
	readonly slice: SliceView;
	/** The slice before it; undefined for the first. */
	readonly before: SliceView | undefined;
	/** The slice file (absolute). */
	readonly file: AbsPath;
	/** The branch checked out. */
	readonly branch: string;
	/** The branch of the feature: that of the nearest slice before it that is no trial, or
	    for the first one the branch that the intent names; undefined when none does. */
	readonly home: string | undefined;
	/** The branch that the slice stands on: that of the trial right before it, else `home`. */
	readonly base: string | undefined;
};

const isTrialName = (branch: string | undefined): branch is string =>
	branch?.startsWith(TRIAL) === true;

/** The places of every slice of the feature on the branch checked out, in order. */
export const placesIn = (root: AbsPath): readonly TrialPlace[] => {
	const { observed, home: odin, repo } = readStatus(root);
	const { feature } = observed;
	if (feature === null) return [];
	const { slug, slices } = feature;
	return slices.map((slice, i) => {
		const home = homeBranch(feature, i);
		const below = slices[i - 1]?.build_branch;
		const isOnTrial = isTrialName(below) && isBranch(root, below);
		return {
			...{ slug, slice, before: slices[i - 1] },
			...{ file: join(odin, slice.file), branch: repo.facts.branch },
			...{ home, base: isOnTrial ? below : home },
		};
	});
};

/** The branch that the work before the slice at `index` stands on. */
const homeBranch = (
	{ slices, branch }: Pick<FeatureView, "slices" | "branch">,
	index: number,
): string | undefined =>
	slices
		.slice(0, index)
		.map(({ build_branch }) => build_branch)
		.findLast((name) => name !== undefined && !isTrialName(name)) ??
	branch ??
	undefined;

/** The branch of a trial of the slice `id` of the feature `slug`. */
export const trialName = (slug: string, id: string): string =>
	`${TRIAL}${slug}-${id}`;

/** The place of the slice `id`, or null when status reads none here. */
export const placeOf = (root: AbsPath, id: string): TrialPlace | null =>
	placesIn(root).find(({ slice }) => slice.id === id) ?? null;

/** A trial, with its branches. */
export type Trial = TrialPlace & {
	readonly root: AbsPath;
	readonly trial: string;
	readonly home: string;
	readonly base: string;
};

/** The slices whose file names a trial's branch, approved by now or not, and those never
    approved whose trial branch holds work that the file does not name: a call that was cut
    off between the two (run-trial-end.ts puts the file right). */
export const trialsIn = (root: AbsPath): readonly Trial[] =>
	placesIn(root).flatMap((place) => {
		const { slice, slug, home, base } = place;
		if (home === undefined || base === undefined) return [];
		const at = { ...place, root, home, base };
		if (isTrialName(slice.build_branch))
			return [{ ...at, trial: slice.build_branch }];
		const trial = trialName(slug, slice.id);
		const isLeft = slice.approval === "none" && hasWork({ root, trial, base });
		return isLeft ? [{ ...at, trial }] : [];
	});

export const isBranch = (root: AbsPath, branch: string): boolean =>
	runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok;

type Branches = Pick<Trial, "root" | "trial" | "base">;

/** Whether the second of two branches holds all of the first. */
const isWithin = (
	{ root }: Pick<Trial, "root">,
	branches: readonly [string, string],
): boolean => runGit(root, ["merge-base", "--is-ancestor", ...branches]).ok;

/** Whether the branch `trial` is there with commits that `base` does not have. */
export const hasWork = ({ root, trial, base }: Branches): boolean =>
	isBranch(root, trial) && !isWithin({ root }, [trial, base]);

/** The setting of a branch that holds the commit it was made on. Git removes it with the
    branch, and it outlives a branch below that is rewritten. */
const startKey = (trial: string): string => `branch.${trial}.odinStart`;

/** Notes that the branch `trial` was made at the commit checked out now. */
export const noteStart = (root: AbsPath, trial: string): void => {
	const what = `cannot note where ${trial} starts`;
	const head = must(root, what, ["rev-parse", "HEAD"]);
	must(root, what, ["config", startKey(trial), head]);
};

/** The commit that the trial was made on, else as far as git can tell it. */
export const startOf = ({ root, slice, trial, base }: Trial): string => {
	const noted = runGit(root, ["config", "--get", startKey(trial)]);
	if (noted.ok) return noted.stdout.trim();
	const fork = runGit(root, ["merge-base", "--fork-point", base, trial]);
	const what = `cannot tell what the trial of ${slice.id} was built on`;
	return fork.ok
		? fork.stdout.trim()
		: must(root, what, ["merge-base", base, trial]);
};

/** Whether the branch `base` below `trial` got commits since `trial` was made on it. */
export const isOldTrial = ({ root, trial, base }: Branches): boolean =>
	!isWithin({ root }, [base, trial]);

/** What git prints for `args`; a Stopped that says `what` failed. */
export const must = (
	root: AbsPath,
	what: string,
	args: readonly string[],
): string => {
	const run = runGit(root, args);
	if (run.ok) return run.stdout.trim();
	throw new Stopped(`${what}: ${gitProblem(run)}`);
};

/** Throws a Stopped that says `what` cannot be done while files are uncommitted. */
export const refuseUncommitted = (root: AbsPath, what: string): void => {
	const { paths } = uncommittedIn(root);
	const [first] = paths;
	if (first === undefined) return;
	const more = paths.length > 1 ? ` and ${paths.length - 1} more` : "";
	throw new Stopped(
		`${what} while ${root} has uncommitted files (${first}${more}): commit them, or move them away, then run odin run again`,
	);
};
