// run-trial.ts: the one slice that `odin run` may build at night before the developer
// approved its contract, a trial. It has no state of its own in any record:
//   the slice file   an ordinary one that stays unapproved, so `odin next` says "approve the
//                    contract" and `odin accept` refuses, which is the truth. Its
//                    `build_branch` begins with `trial/`, and nothing else marks it;
//   the branch       `trial/<feature>-<slice>`, made on the feature's branch where the slice
//                    before it stands. The feature's branch does not move.
// It is opened (openTrial) only for a contract whose very text every reviewer of the lane
// read without a blocker (run-contract-read.ts), and only on top of a slice that is
// accepted, or proven and waiting. One slice deep: a trial is never the base of another
// (`odin next --suppose-accepted` passes no unapproved slice).
// In the morning the slice before it is asked first (trialIn, for run-decision.ts planAt),
// then its contract; run-trial-end.ts does what the answer says.
//
// Importable: MAX_TRIALS, trialSlice, trialIn, hasTrial, trialSpot, openTrial.

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { gitProblem, runGit } from "./git.ts";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";
import type { Plan } from "./run-step.ts";
import { TRIAL } from "./status-artifacts.ts";
import { readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";
import {
	isBranch,
	isOldTrial,
	placeOf,
	type TrialPlace,
	trialsIn,
	writeBranch,
} from "./trial-branch.ts";

/** How many slices a night builds beyond what the developer approved. */
export const MAX_TRIALS = 1;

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

/** The trial of the slice `id` in the worktree at `root`: `open`, `old` when the feature's
    branch got commits since it was made, or null for none. */
export const hasTrial = (root: AbsPath, id: string): "open" | "old" | null => {
	const found = trialsIn(root).find(({ slice }) => slice.id === id);
	if (found === undefined || !isBranch(root, found.trial)) return null;
	return isOldTrial(root, found) ? "old" : "open";
};

/** Why no trial of the slice at `place` can stand on the branch checked out, or null. */
const noBase = ({ slice, before, branch }: TrialPlace): string | null => {
	if (before === undefined)
		return `${slice.id} is the first slice, so nothing is approved below it`;
	return before.build_branch === branch
		? null
		: `${branch} is not the branch that ${before.id} was built on`;
};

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
	const branch = `${TRIAL}${place.slug}-${id}`;
	return isBranch(root, branch)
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
	const run = runGit(root, ["switch", "--quiet", "--create", branch]);
	if (!run.ok) return { why: gitProblem(run) };
	try {
		writeBranch(file, branch);
	} catch (error) {
		runGit(root, ["switch", "--quiet", from]);
		runGit(root, ["branch", "--quiet", "-d", branch]);
		return { why: error instanceof Error ? error.message : String(error) };
	}
	return { branch };
};
