// run-renamed.ts: a worktree whose branch was renamed while a feature was at work there. A
// feature is found by the branch that its files name, so after `git branch -m` `odin next`
// says that nothing is in progress (`start`), and what the feature waited for would be gone
// without a word. The run's folder still says which feature it moved there, and git's
// reflog that the branch had the feature's name: then nothing can be told until the branch
// has its name again. A branch that was made or switched to is new work, and no refusal.
//
// Importable: refuseRenamed.

import { History } from "./acceptance-history.ts";
import type { RunLog } from "./run-log.ts";
import { isStarted } from "./run-overlap.ts";
import { Stopped } from "./run-step.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { pickNamed, readStatus } from "./status-read.ts";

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

/** Throws a Stopped when the feature that `odin run` moved last in the worktree at `root`
    is hidden by a renamed branch. For a worktree where nothing is in progress. */
export const refuseRenamed = (root: string, log: RunLog): void => {
	const { repo, picked } = readStatus(root, pickNamed);
	const { features } = picked;
	if ("status" in features)
		throw new Stopped(`cannot tell the features: ${features.reason}`);
	const moved = movedIn(features, log);
	if (moved === null) return;
	const old = new History(repo).renamedHere(branchesOf(moved.feature));
	if (old === undefined) return;
	const { branch } = repo.facts;
	throw new Stopped(
		`cannot tell what ${moved.name} waits for: its branch ${old} was renamed to ${branch}, which no feature names. Give it its name again with git branch -m ${branch} ${old}`,
	);
};
