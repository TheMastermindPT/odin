// trial-commits.ts: which commits on the branch of a trial (trial-branch.ts) no session of
// `odin run` made, so that they may be the developer's own, and the name under which such a
// branch stays when the trial is dropped (run-trial-end.ts). Whoever asks about the trial
// tells them first (night-notes.ts).
//
// Importable: startKey, handMade, keptName, leftBranches.

import { commitsByHand } from "./night-commits.ts";
import { type SliceView, TRIAL } from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";

/** The setting of a branch that holds the commit it was made on. Git removes it with the
    branch, and it outlives a branch below that is rewritten. */
export const startKey = (trial: string): string => `branch.${trial}.odinStart`;

type At = {
	readonly commonDir: string;
	readonly root: string;
	/** The slug of the feature. */
	readonly feature: string;
	readonly trial: string;
	/** The branch that the trial stands on. */
	readonly base: string;
};

/** The commits of the trial's own that no session made, `abc1234 subject`; null when git or
    the log cannot tell. */
export const handMade = ({
	trial,
	base,
	...at
}: At): readonly string[] | null => {
	const noted = readGit(at.root, ["config", "--get", startKey(trial)]);
	const start = noted.ok ? [`^${noted.stdout.trim()}`] : [];
	const revs = [`refs/heads/${trial}`, `^refs/heads/${base}`, ...start];
	return commitsByHand(at, { feature: at.feature, revs });
};

const isBranch = (root: string, name: string): boolean =>
	readGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).ok;

/** The name that the branch `trial` gets when it is dropped with commits of the developer:
    one that no branch has. */
export const keptName = (root: string, trial: string): string => {
	const first = `${trial}.kept`;
	for (let n = 2, name = first; ; name = `${first}-${n++}`)
		if (!isBranch(root, name)) return name;
};

/** The branches of trials of `slice` that nothing uses any more: one that did not go onto
    the work below it, and those that were dropped with commits of the developer. */
export const leftBranches = (
	root: string,
	feature: string,
	{ id, build_branch }: Pick<SliceView, "id" | "build_branch">,
): readonly string[] => {
	const name = `${TRIAL}${feature}-${id}`;
	const refs = [name, `${name}.kept`, `${name}.kept-*`];
	const run = readGit(root, [
		"for-each-ref",
		"--format=%(refname:lstrip=2)",
		...refs.map((ref) => `refs/heads/${ref}`),
	]);
	if (!run.ok) return [];
	return run.stdout
		.split("\n")
		.filter((branch) => branch !== "" && branch !== build_branch);
};
