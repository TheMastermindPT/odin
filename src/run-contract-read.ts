// run-contract-read.ts: whether the contract of a slice was read as by day before `odin run`
// builds it as a trial (run-trial.ts): every reviewer of the lane, in the session that wrote
// it or a later one, to the end and without a blocker.
//
// Importable: isContractRead.

import {
	type ReviewLine,
	readOwnReviews,
} from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import type { Newest } from "./run-log.ts";
import type { Repo } from "./status-git.ts";

const isClear = (review: ReviewLine | undefined): boolean =>
	review !== undefined &&
	review.result === "read" &&
	review.inspection === "complete" &&
	review.blockers === 0;

/** When the newest design session of `label` began (ms), or null for none. */
const designedSince = (
	turns: readonly Newest[],
	label: string,
): number | null => {
	const newest = turns.findLast(
		({ step }) => step.stage === "design" && step.label === label,
	);
	const first = turns.find(({ step }) => step.id === newest?.step.id);
	return first?.step.since ?? null;
};

/** Whether every reviewer read the contract that the design session of `label` (`alpha
    s2`) wrote, by the newest report of each since that session began, without a blocker.
    A line of the record that cannot be read may hold one. */
export const isContractRead = (
	{ commonDir, root }: Pick<Repo, "commonDir" | "root">,
	turns: readonly Newest[],
	label: string,
): boolean => {
	const since = designedSince(turns, label);
	if (since === null) return false;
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
