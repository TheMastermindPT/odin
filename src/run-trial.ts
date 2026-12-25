// run-trial.ts: the one slice that `odin run` may build at night before the developer
// approved its contract, a trial. It has no state of its own in any record:
//   the slice file   an ordinary one that stays unapproved, so `odin next` says "approve the
//                    contract" and `odin accept` refuses, which is the truth. Its
//                    `build_branch` begins with `trial/`, and nothing else marks it;
//   the branch       `trial/<feature>-<slice>`, made on the feature's branch where the slice
//                    before it stands. The feature's branch does not move.
// It is opened (openTrial) only for a contract that every reviewer of the lane read in the
// session that wrote it, or a later one, and ended without a blocker (isContractRead), and
// only on top of a slice that is accepted, or proven and waiting. One slice deep: a trial is
// never the base of another (`odin next --suppose-accepted` passes no unapproved slice).
//
// In the morning the slice before it is asked first (trialIn, for run-decision.ts planAt).
// Once the contract is approved, settleTrial moves the feature's branch forward to the
// trial's commit and removes the trial branch. Commit and contract are the same, so its
// proofs and reviews count; a changed behaviour changes the contract's hash, and they are
// owed again. No file in the worktree is touched for that. Refused, it is the branch that
// the developer deletes.
//
// Importable: trialSlice, trialIn, isOpenTrial, isContractRead, openTrial,
// settleTrial.

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type ReviewLine,
	readOwnReviews,
} from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { gitProblem, runGit } from "./git.ts";
import { replaceFile } from "./odin-dir.ts";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";
import type { Newest } from "./run-log.ts";
import { type Plan, Stopped } from "./run-step.ts";
import { isApproved, isTrial, TRIAL } from "./status-artifacts.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";
import { readStatus } from "./status-read.ts";

/** The id of the one slice whose finished contract `plan` asks to approve; null for any
    other step, also when the intent waits for its approval too. */
export const trialSlice = ({ state, toApprove = [] }: Plan): string | null => {
	const [file, ...more] = toApprove;
	if (state !== "approve" || file === undefined || more.length > 0) return null;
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

/** The slice `id` of the feature on this branch, the one before it, and its file. */
const placeOf = (root: AbsPath, id: string) => {
	const { observed, home, repo } = readStatus(root);
	const { feature } = observed;
	const slices = feature?.slices ?? [];
	const index = slices.findIndex((slice) => slice.id === id);
	const slice = slices[index];
	if (feature === null || slice === undefined) return null;
	return {
		slug: feature.slug,
		slice,
		before: slices[index - 1],
		file: join(home, slice.file),
		branch: repo.facts.branch,
	};
};

/** Whether the trial of the slice `id` is open in the worktree at `root`. */
export const isOpenTrial = (root: AbsPath, id: string): boolean => {
	const place = placeOf(root, id);
	return (
		place !== null &&
		isTrial(place.slice) &&
		place.slice.build_branch === place.branch
	);
};

const isClear = (review: ReviewLine | undefined): boolean =>
	review !== undefined &&
	review.result === "read" &&
	review.inspection === "complete" &&
	review.blockers === 0;

/** Whether every reviewer read the contract that the design session of `label` (`alpha
    s2`) wrote, by the newest report of each since that session began, without a blocker.
    A line of the record that cannot be read may hold one. */
export const isContractRead = (
	{ commonDir, root }: Pick<Repo, "commonDir" | "root">,
	turns: readonly Newest[],
	label: string,
): boolean => {
	const { step } =
		turns.findLast(
			(t) => t.step.stage === "design" && t.step.label === label,
		) ?? {};
	const since = turns.find((t) => t.step.id === step?.id)?.step.since;
	if (since === undefined) return false;
	const { records, doubts } = readOwnReviews(commonDir, root);
	if (doubts.some(({ until }) => until >= since)) return false;
	const reports = records.filter(
		(r): r is ReviewLine =>
			r.kind === "review" &&
			r.mode !== "candidate" &&
			Date.parse(r.at) >= since,
	);
	return REVIEW_ROLES.every((role) =>
		isClear(reports.findLast((r) => r.role === role)),
	);
};

const FRONT = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const FIELD = /^build_branch:.*$/m;

/** Writes `branch` as the `build_branch` of the slice file, which is no part of what is
    approved (append-only.mjs). */
const writeBranch = (file: AbsPath, branch: string): void => {
	const text = readFileSync(file, "utf-8");
	const line = `build_branch: ${branch}`;
	const changed = text.replace(FRONT, (_, open, fields: string, close) => {
		const eol = close.startsWith("\r") ? "\r\n" : "\n";
		const own = FIELD.test(fields)
			? fields.replace(/^build_branch:[^\r\n]*/m, () => line)
			: `${fields}${eol}${line}`;
		return `${open}${own}${close}`;
	});
	if (changed === text)
		throw new Error(`${file} has no frontmatter to write in`);
	replaceFile(file, changed);
};

const must = (root: AbsPath, what: string, args: readonly string[]): string => {
	const run = runGit(root, args);
	if (run.ok) return run.stdout.trim();
	throw new Stopped(`${what}: ${gitProblem(run)}`);
};

const isBranch = (root: AbsPath, branch: string): boolean =>
	runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok;

/** Opens the trial of the slice `id` in the worktree at `root`: its branch, null when that
    is done, or why it cannot be opened. */
export const openTrial = (
	root: AbsPath,
	id: string,
): { readonly branch: string } | { readonly why: string } => {
	const place = placeOf(root, id);
	if (place === null) return { why: `odin status reads no slice ${id} here` };
	const { slug, before, file, branch: from } = place;
	if (before === undefined)
		return { why: `${id} is the first slice, so nothing is approved below it` };
	if (before.build_branch !== from)
		return { why: `${from} is not the branch that ${before.id} was built on` };
	const branch = `${TRIAL}${slug}-${id}`;
	if (isBranch(root, branch))
		return { why: `the branch ${branch} of an earlier trial is still there` };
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

type Move = {
	readonly root: AbsPath;
	readonly id: string;
	readonly file: AbsPath;
	readonly trial: string;
	readonly home: string;
	readonly isOnTrial: boolean;
};

/** Refuses a move that would leave work behind or change another worktree. */
const checkMove = ({ root, id, trial, home }: Move): void => {
	const isAhead = runGit(root, ["merge-base", "--is-ancestor", home, trial]).ok;
	if (!isAhead)
		throw new Stopped(
			`${home} went on since the trial of ${id} was built on it, so ${trial} cannot become its next commits: in ${root} run git rebase ${home}, then odin run again; the proofs of ${id} are owed again`,
		);
	const other = listWorktrees(root).find(
		({ branch, path }) => branch === home && path !== root,
	);
	if (other !== undefined)
		throw new Stopped(
			`${home} is checked out in ${other.path}, so the approved trial of ${id} cannot move it: switch that worktree to another branch, then run odin run again`,
		);
};

/** Moves the feature's branch to the trial's commit. The files are those of that commit
    already, so only the refs change; done again after a cut, it ends the same. */
const move = (at: Move): void => {
	const { root, id, trial, home, file, isOnTrial } = at;
	const what = `cannot move ${home} to the approved trial of ${id}`;
	checkMove(at);
	if (isOnTrial) {
		const [tip, old] = [trial, home].map((name) =>
			must(root, what, ["rev-parse", "--verify", `refs/heads/${name}`]),
		) as [string, string];
		must(root, what, ["update-ref", `refs/heads/${home}`, tip, old]);
		must(root, what, ["symbolic-ref", "HEAD", `refs/heads/${home}`]);
	} else must(root, what, ["merge", "--quiet", "--ff-only", trial]);
	writeBranch(file, home);
	must(root, what, ["branch", "--quiet", "-d", trial]);
};

/** Ends the trials of the feature in the worktree at `root` whose contract is approved by
    now; a line for each. Throws a Stopped when one cannot be. */
export const settleTrial = (root: AbsPath): readonly string[] => {
	const { observed, home, repo } = readStatus(root);
	const { branch } = repo.facts;
	const slices = observed.feature?.slices ?? [];
	return slices.flatMap((slice, i) => {
		const { id, build_branch: trial = "", approval } = slice;
		const own = slices[i - 1]?.build_branch;
		if (!trial.startsWith(TRIAL) || !isApproved(approval)) return [];
		if (own === undefined || ![trial, own].includes(branch)) return [];
		const file = join(home, slice.file);
		const isOnTrial = branch === trial;
		move({ root, id, file, trial, home: own, isOnTrial });
		return [`the approved trial of ${id} is now on ${own}`];
	});
};
