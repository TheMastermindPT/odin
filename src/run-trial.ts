// run-trial.ts: a slice that `odin run` may build at night before the developer approved its
// contract, a trial. It has no state of its own in any record:
//   the slice file   an ordinary one that stays unapproved, so `odin next` says "approve the
//                    contract" and `odin accept` refuses, which is the truth. Its
//                    `build_branch` begins with `trial/`, and nothing else marks it;
//   the branch       `trial/<feature>-<slice>`, made on the feature's branch where the slice
//                    before it stands. The feature's branch does not move.
// It is opened (openTrial) only for a contract whose very text every reviewer of the lane
// read without a blocker (run-contract-read.ts), and only on top of a slice that is
// accepted, or proven and waiting. The first slice stands on the branch that the intent
// names. A trial may stand on a proven trial, up to `night.max_trials` in a row, when each
// reader of the one below said that its contract leaves no product choice open: else the
// developer's word on that one could undo all that stands on it.
// In the morning the slice before it is asked first (trialIn, for run-decision.ts planAt),
// then its contract; run-trial-end.ts does what the answer says.
//
// Importable: maxTrials, trialSlice, trialIn, supposeWaiting, hasTrial, whyShared,
// trialSpot, openTrial.

import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { writeBranch } from "./build-branch.ts";
import { gitProblem, runGit } from "./git.ts";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";
import { configOf } from "./run-limit.ts";
import type { Plan } from "./run-step.ts";
import { TRIAL } from "./status-artifacts.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";
import {
	hasWork,
	isBranch,
	isOldTrial,
	noteStart,
	placeOf,
	placesIn,
	type TrialPlace,
	trialName,
	trialsIn,
} from "./trial-branch.ts";

/** How many slices a night builds beyond what the developer approved, one on the other:
    `night.max_trials` of the repository of `repo`. */
export const maxTrials = (repo: Pick<Repo, "commonDir" | "root">): number =>
	configOf(repo).night.max_trials;

/** The id of the one slice whose finished contract `plan` asks to approve; null for any
    other step, also when the intent waits for its approval too. */
export const trialSlice = ({ state, toApprove = [] }: Plan): string | null => {
	const [file = "", ...more] = toApprove;
	if (state !== "approve" || more.length > 0) return null;
	return SLICE_FILE_NAME.exec(basename(file))?.[2] ?? null;
};

/** The same when that slice is a trial already. */
export const trialIn = (root: AbsPath, plan: Plan): string | null => {
	const id = trialSlice(plan);
	const [file = ""] = plan.toApprove ?? [];
	if (id === null) return null;
	const { root: home } = homeOf(readRepo(root));
	const { build_branch: branch } = parseFrontmatter(
		readFileSync(join(home, file), "utf-8"),
	);
	return branch?.startsWith(TRIAL) ? id : null;
};

/** The arguments of `odin next` that suppose approved every finished contract that waits: so
    that one which comes later does not hide what the first of them owes. */
export const supposeWaiting = (root: AbsPath): readonly string[] =>
	placesIn(root)
		.filter(({ slice }) => slice.approval === "none")
		.flatMap(({ slice }) => ["--suppose-approved", slice.id]);

/** The trial of the slice `id` in the worktree at `root`: `open`, `old` when the branch
    below it got commits since it was made, or null for none. */
export const hasTrial = (root: AbsPath, id: string): "open" | "old" | null => {
	const found = trialsIn(root).find(({ slice }) => slice.id === id);
	if (found === undefined || !isBranch(root, found.trial)) return null;
	return isOldTrial(found) ? "old" : "open";
};

/** Why no trial of the slice at `place` can stand on the branch checked out, or null. */
const noBase = (place: TrialPlace): string | null => {
	const { slice, before, branch, home, base, file } = place;
	const shared = whyShared(file);
	if (shared !== null) return shared;
	const from = before?.build_branch ?? home;
	if (from === branch && base === branch) return null;
	return before === undefined
		? `${branch} is not ${home ?? "known as"} the branch of the feature, where its first slice ${slice.id} begins`
		: `${branch} is not the branch that ${before.id} was built on`;
};

/** Why no trial can stand where the artifact `file` is one that git tracks or would add;
    null when git ignores it. The branch line of a trial is written into its slice file, and
    on a branch of its own that line would be lost with the branch. */
export const whyShared = (file: AbsPath): string | null =>
	runGit(dirname(file), ["check-ignore", "--quiet", file]).ok
		? null
		: `git does not ignore ${basename(file)}, so its branch line would be committed on the trial's branch alone; trials need .odin/ ignored`;

type Why = { readonly why: string };

/** Where the trial of the slice `id` would be opened: its place and its branch, or why it
    cannot be. Changes nothing. */
export const trialSpot = (
	root: AbsPath,
	id: string,
): Why | { readonly place: TrialPlace; readonly branch: string } => {
	const place = placeOf(root, id);
	if (place === null) return { why: `odin status reads no slice ${id} here` };
	const why = noBase(place);
	if (why !== null) return { why };
	const branch = trialName(place.slug, id);
	const { base = "" } = place;
	return hasWork({ root, trial: branch, base })
		? { why: `the branch ${branch} of an earlier trial is still there` }
		: { place, branch };
};

/** Opens the trial of the slice `id` in the worktree at `root`: its branch, or why it
    cannot be opened. */
export const openTrial = (
	root: AbsPath,
	id: string,
): { readonly branch: string } | Why => {
	const spot = trialSpot(root, id);
	if ("why" in spot) return spot;
	const { branch } = spot;
	const { file, branch: from } = spot.place;
	// One that is left there without work of its own is made anew.
	const run = runGit(root, ["switch", "--quiet", "--force-create", branch]);
	if (!run.ok) return { why: gitProblem(run) };
	try {
		noteStart(root, branch);
		writeBranch(file, branch);
	} catch (error) {
		runGit(root, ["switch", "--quiet", from]);
		runGit(root, ["branch", "--quiet", "-d", branch]);
		return { why: error instanceof Error ? error.message : String(error) };
	}
	return { branch };
};
