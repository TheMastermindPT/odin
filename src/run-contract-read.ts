// run-contract-read.ts: whether the contract of a slice was read as by day before `odin run`
// builds it as a trial (run-trial.ts): every reviewer of the lane read a packet of the very
// text that stands in the slice file now, whole, to its end and without a blocker. A
// report is joined to that text by its packet's hash, and the packet by the hash of the
// text it shows (review-log.ts recordIntent), so a word changed after the reviews makes
// them reviews of another contract.
//
// Importable: isContractRead.

import { readFileSync } from "node:fs";
import {
	type ReviewLine,
	readIntentPackets,
	readOwnReviews,
} from "../skills/_shared/review-record.mjs";
import { REVIEW_ROLES } from "../skills/_shared/review-report.mjs";
import type { AbsPath } from "./packet-types.ts";
import { reviewedText } from "./review-log.ts";
import type { Repo } from "./status-git.ts";

const isClear = (review: ReviewLine): boolean =>
	review.result === "read" &&
	review.read === "full" &&
	review.inspection === "complete" &&
	review.blockers === 0;

/** Whether every reviewer read what the slice `file` says now, by the newest report of
    each that may be about it. One that names no packet Odin knows may be, and so may a
    line of the record that cannot be read: neither is clear. */
export const isContractRead = (
	{ commonDir, root }: Pick<Repo, "commonDir" | "root">,
	file: AbsPath,
): boolean => {
	const text = reviewedText(readFileSync(file, "utf-8"));
	const packets = readIntentPackets(commonDir, root);
	const [shown = [], others = []] = [true, false].map((isOwn) =>
		packets.records.filter((p) => (p.text_sha256 === text) === isOwn),
	);
	const [first] = shown;
	if (first === undefined) return false;
	const since = Date.parse(first.at);
	const { records, doubts } = readOwnReviews(commonDir, root);
	if ([...packets.doubts, ...doubts].some(({ until }) => until >= since))
		return false;
	const reports = records
		.filter((r): r is ReviewLine => r.kind === "review")
		.filter((r) => Date.parse(r.at) >= since && r.mode !== "candidate")
		.filter((r) => !others.some(isOf(r)));
	return REVIEW_ROLES.every((role) => {
		const newest = reports.findLast((r) => r.role === role);
		return newest !== undefined && isClear(newest) && shown.some(isOf(newest));
	});
};

/** Whether a packet is the one that `review` names. */
const isOf =
	(review: ReviewLine) =>
	({ packet_sha256: sha }: { readonly packet_sha256: string }): boolean =>
		review.packet_sha256 === sha;
