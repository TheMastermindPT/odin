// run-contract-read.ts: whether the contract of a slice was read as by day before `odin run`
// builds it as a trial (run-trial.ts): every reviewer of the lane read a packet of the very
// text that stands in the slice file now, whole, to its end and without a blocker. A
// report is joined to that text by its packet's hash, and the packet by the hash of the
// text it shows (review-log.ts recordIntent), so a word changed after the reviews makes
// them reviews of another contract.
//
// The same reports say how many product choices the contract leaves open that a slice built on
// it would have to be done again for (openChoiceIn): with one of these, no other trial is
// built on this one. Small ones are named in the report, and not counted.
//
// Importable: whyUnread, openChoiceIn, Unread.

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

/** Why the newest report `review` of a role on the text is no yes to it, or null. */
const whyNotClear = (review: ReviewLine): string | null => {
	if (isClear(review)) return null;
	const { role, blockers } = review;
	return blockers > 0
		? `${role} found ${blockers} blocker${blockers === 1 ? "" : "s"}`
		: `${role} did not read it to the end`;
};

/** Why a contract is no reviewed one. */
export type Unread = {
	readonly why: string;
	/** Whether reports are missing, not bad: one more session may bring them, a second
	    one that brings none will not. */
	readonly isUnnamed: boolean;
};

const unnamed = (who: string): Unread => ({
	why: `no ${who} names this text`,
	isUnnamed: true,
});
const NOBODY = unnamed("reviewer's report");

/** Why the slice `file` as it stands now is not read by every reviewer; null when it is. */
export const whyUnread = (repo: Home, file: AbsPath): Unread | null => {
	const read = readBy(repo, file);
	return "why" in read ? read : null;
};

/** Which product choice the contract in the slice `file` leaves open, by those who read it
    as it stands now; null when each of them reported none. One who does not say counts as
    one who found one. */
export const openChoiceIn = (repo: Home, file: AbsPath): string | null => {
	const read = readBy(repo, file);
	if ("why" in read) return read.why;
	const found = read.reports.find(({ open_choices }) => open_choices !== 0);
	if (found === undefined) return null;
	const { role, open_choices: count } = found;
	return typeof count === "number"
		? `${role} reported ${count} open product choice${count === 1 ? "" : "s"} in its contract that slices above rest on`
		: `${role} did not say whether its contract leaves a product choice open that slices above rest on`;
};

type Home = Pick<Repo, "commonDir" | "root">;

/** The report of each reviewer on what the slice `file` says now, the newest that may be
    about it, or why it is not read. A report that names no packet Odin knows may be about
    it, and so may a line of the record that cannot be read: neither is clear. */
const readBy = (
	{ commonDir, root }: Home,
	file: AbsPath,
): Unread | { readonly reports: readonly ReviewLine[] } => {
	const text = reviewedText(readFileSync(file, "utf-8"));
	const packets = readIntentPackets(commonDir, root);
	const [shown = [], others = []] = [true, false].map((isOwn) =>
		packets.records.filter((p) => (p.text_sha256 === text) === isOwn),
	);
	const [first] = shown;
	if (first === undefined) return NOBODY;
	const since = Date.parse(first.at);
	const { records, doubts } = readOwnReviews(commonDir, root);
	const doubt = [...packets.doubts, ...doubts].find((d) => d.until >= since);
	if (doubt !== undefined)
		return {
			why: `a line of the review record cannot be read (${doubt.why})`,
			isUnnamed: true,
		};
	const reports = records
		.filter((r): r is ReviewLine => r.kind === "review")
		.filter((r) => Date.parse(r.at) >= since && r.mode !== "candidate")
		.filter((r) => !others.some(isOf(r)));
	return judged(
		REVIEW_ROLES.flatMap((role) => {
			const newest = reports.findLast((r) => r.role === role);
			return newest !== undefined && shown.some(isOf(newest)) ? [newest] : [];
		}),
	);
};

/** The reports `found` on the text, or why they are no full and clear set. */
const judged = (
	found: readonly ReviewLine[],
): Unread | { readonly reports: readonly ReviewLine[] } => {
	const [bad] = found.flatMap((report) => whyNotClear(report) ?? []);
	if (bad !== undefined) return { why: bad, isUnnamed: false };
	if (found.length === 0) return NOBODY;
	const missing = REVIEW_ROLES.filter(
		(role) => !found.some((r) => r.role === role),
	);
	return missing.length === 0
		? { reports: found }
		: unnamed(`report of ${missing.join(" and ")}`);
};

/** Whether a packet is the one that `review` names. */
const isOf =
	(review: ReviewLine) =>
	({ packet_sha256: sha }: { readonly packet_sha256: string }): boolean =>
		review.packet_sha256 === sha;
