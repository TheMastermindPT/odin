// run-renamed.ts: a worktree whose branch was renamed while a feature was at work there. A
// feature is found by the branch that its files name, so after `git branch -m` `odin next`
// says that nothing is in progress (`start`), and what the feature waited for would be gone
// without a word. The run's folder still says which feature it moved there, and git's
// reflog that the branch had the feature's name. That is one line beside whatever `odin
// run` and its list say, never a stop: a branch may be renamed for new work. There is none
// once every slice of the feature was accepted at a commit that the target holds, or when
// the branch was made or switched to.
//
// Importable: renamedNote.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { History } from "./acceptance-history.ts";
import type { RunLog } from "./run-log.ts";
import { isStarted } from "./run-overlap.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";
import { pickNamed, readStatus } from "./status-read.ts";
import { INTEGRATION_REFS } from "./target-merge.ts";

type Moved = {
	/** The feature and slice, as the lines of the run named them. */
	readonly name: string;
	readonly feature: FeatureView;
};

/** The one of `features` that `odin run` moved last where it keeps `log`, or null. */
const movedIn = (
	features: readonly FeatureView[],
	log: RunLog,
): Moved | null => {
	const name = log.read().turns.at(-1)?.step.label ?? "";
	const [slug] = name.split(" ");
	const feature = features.find((one) => one.slug === slug);
	if (feature !== undefined) return { name, feature };
	// A run that stopped before its first session logged no turn.
	const started = features.find((one) => isStarted(log.root, one.slug));
	return started === undefined
		? null
		: { name: started.slug, feature: started };
};

const branchesOf = ({ branch, slices }: FeatureView): readonly string[] =>
	[branch, ...slices.map((slice) => slice.build_branch)].filter(
		(name) => typeof name === "string",
	);

/** Whether the target holds the commit at which every slice was accepted. */
const isMerged = (root: string, { slices }: FeatureView): boolean => {
	const targets = INTEGRATION_REFS.filter(
		(ref) => readGit(root, ["rev-parse", "--verify", "-q", ref]).ok,
	);
	const isIn = (commit: string): boolean =>
		targets.some((ref) => isAncestor(root, commit, ref));
	const commits = slices.map(({ acceptance }) => acceptance?.commit ?? null);
	return (
		commits.length > 0 &&
		commits.every((commit) => commit !== null && isIn(commit))
	);
};

const noteOf = (root: string, log: RunLog): string | null => {
	const { repo, picked } = readStatus(root, pickNamed);
	const { features } = picked;
	if ("status" in features)
		throw new Error(`the features cannot be read (${features.reason})`);
	const moved = movedIn(features, log);
	if (moved === null || isMerged(root, moved.feature)) return null;
	const old = new History(repo).renamedHere(branchesOf(moved.feature));
	if (old === undefined) return null;
	const { branch } = repo.facts;
	return `${moved.name} is not found here: its branch ${old} was renamed to ${branch}, which no feature names. To go on with it, give the branch its name again: git branch -m ${branch} ${old}`;
};

/** What to say of a renamed branch that hides the feature `odin run` moved last in the
    worktree at `root`, or null. For a worktree whose branch no feature names. What cannot
    be read is said too, and stops nothing either. */
export const renamedNote = (root: string, log: RunLog): string | null => {
	try {
		return noteOf(root, log);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return `cannot tell whether a renamed branch hides a feature here: ${why}`;
	}
};
