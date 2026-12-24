// next-review.ts: the step of a normal-lane slice whose gates pass, by the review record
// (review-read.ts). Both are the developer's: `odin next` never accepts.
//   accept-owed       every reviewer reported 0 blockers on this commit, or on one that
//                     differs only in tests, documents and `.odin/`, whose files are named;
//   review-or-accept  anything else, with what is known; nothing on record asks as before.
// The text says what was reported, never that the code is right.
//
// Importable: reviewStep.

import { readReviewRecord } from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import type { NextReads } from "./next-read.ts";
import { type Step, short, step } from "./next-state.ts";
import { changedFiles } from "./packet-writeset.ts";
import { type Ask, type ReviewState, reviewState } from "./review-read.ts";
import { readGit } from "./status-git.ts";

/** The slice as the step names it. */
type Slice = {
	readonly id: string;
	/** As the caller opens it. */
	readonly file: string;
	readonly acceptance: string;
};

type Clean = Extract<ReviewState, { readonly kind: "clean" }>;

const counted = (n: number, what: string): string =>
	`${n} ${what}${n === 1 ? "" : "s"}`;

const awaiting = (evidence: readonly string[]) =>
	({ name: "acceptance", state: "awaiting", evidence }) as const;

const acceptOwed = (
	{ id, acceptance }: Slice,
	{ candidate }: Ask,
	{ at, concerns, suggestions, unread }: Clean,
): Step => {
	const c7 = short(candidate);
	const since =
		unread.length === 0
			? ""
			: `; no reviewer read what changed since: ${unread.join(", ")}`;
	return step({
		state: "accept-owed",
		stage: "implement",
		next: `none (the developer accepts ${id} at ${c7}, then odin accept: ${REVIEW_ROLES.join(", ")} reported 0 blockers at ${short(at)}, with ${counted(concerns, "concern")} and ${counted(suggestions, "suggestion")}${since})`,
		reason: `the gates of ${id} pass at ${c7}, and its reviewers reported 0 blockers at ${short(at)}`,
		gate: awaiting([
			`acceptance: ${acceptance}`,
			...REVIEW_ROLES.map(
				(role) => `review: ${role} 0 blockers at ${short(at)}`,
			),
			...unread.map((path) => `not reviewed: ${path}`),
		]),
	});
};

const reviewOrAccept = (
	{ id, file, acceptance }: Slice,
	{ candidate }: Ask,
	known: string | null,
): Step => {
	const c7 = short(candidate);
	const lead =
		known === null
			? `odin next cannot tell whether the candidate review of ${id} at ${c7} ran`
			: `the candidate review of ${id} at ${c7} is not clean on record: ${known}`;
	return step({
		state: "review-or-accept",
		stage: "implement",
		next: `none (${lead}: run /odin:implement ${file} to review it, or the developer accepts it, then odin accept)`,
		reason: `the gates of ${id} pass at ${c7}; ${known ?? "no candidate review is on record"}`,
		gate: awaiting([`acceptance: ${acceptance}`]),
	});
};

/** Whether no local branch holds `commit`, as after an amend; also when git cannot tell. */
const isOnNoBranch = (root: string, commit: string): boolean => {
	const run = readGit(root, [
		...["for-each-ref", "--count=1", `--contains=${commit}`, "refs/heads"],
	]);
	return !run.ok || run.stdout.trim() === "";
};

/** The step of `slice`, whose gates pass for `ask` (see the header). */
export const reviewStep = (r: NextReads, slice: Slice, ask: Ask): Step => {
	const record = readReviewRecord(r.commonDir);
	for (const { why } of record.doubts) r.notes.add(`review record: ${why}`);
	const changed = (from: string, to: string) => {
		try {
			return changedFiles(r.root, from, to).map(({ path }) => path);
		} catch {
			// The commit is gone, which reviewState tells as such.
			return null;
		}
	};
	const isCommit = (sha: string) => r.commitOf(sha) !== null;
	const isAncestor = r.reaches;
	const isInHistory = (sha: string) =>
		sha !== ask.base &&
		isAncestor(ask.base, sha) &&
		(isAncestor(sha, ask.candidate) || isOnNoBranch(r.root, sha));
	const reads = { record, changed, isCommit, isAncestor, isInHistory };
	const state = reviewState(reads, ask);
	if (state.kind === "clean") return acceptOwed(slice, ask, state);
	const known = state.kind === "none" ? null : state.known.join("; ");
	return reviewOrAccept(slice, ask, known);
};
