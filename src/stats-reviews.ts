// stats-reviews.ts — the `odin stats` sections read from the triaged review tables under
// `.odin/`: review yield per reviewer source, the mechanism-scout triage outcome
// (how many fixed blockers read `fixed — mechanism:` versus `fixed — patch:`), and the
// escapes of reduced review runs (review-yield.mjs readEscapes). The
// files, rows and resolutions are read by review-yield.mjs (readReviews); nothing is
// parsed here.
//
// A review row carries no date, so under `--since` both sections are unavailable rather
// than counting rows from outside the range. No folder, no file and no tagged
// resolution are each unavailable with why, never a zero. A file or row that could not
// be read makes the sections incomplete (`complete: false`) and is named.

import { lstatSync } from "node:fs";
import {
	countBySource,
	readEscapes,
	readReviews,
	yieldOf,
} from "../skills/_shared/review-yield.mjs";
import { type Unavailable, unavailable } from "./stats-log.ts";

/** Why a narrowed range cannot select review rows: they carry no date and no branch. */
const unselectable = ({ since, branch }: ReviewRange): Unavailable | null => {
	if (since && branch)
		return unavailable(
			"review tables carry no dates or branch, so --since and --branch cannot select their rows",
		);
	if (since)
		return unavailable(
			"review tables carry no dates, so --since cannot select their rows",
		);
	if (branch)
		return unavailable(
			"review tables carry no branch, so --branch cannot select their rows",
		);
	return null;
};

/** Which range filters are set. */
type ReviewRange = { readonly since: boolean; readonly branch: boolean };

type Sections = {
	readonly reviewYield: object;
	readonly triage: object;
	readonly escapes: object;
	readonly diagnostics: readonly string[];
};

const both = (gap: Unavailable): Sections => ({
	reviewYield: gap,
	triage: gap,
	escapes: gap,
	diagnostics: [],
});

/** The escapes section: late important or critical findings on the files of a reduced
    review run (review-yield.mjs readEscapes), unavailable when no reduced run was
    recorded. */
const escapesSection = (roots: readonly string[], primary: string) => {
	const read = readEscapes(roots);
	if (read.verifier_skipped + read.fix_packets === 0)
		return unavailable(
			`no reduced review run (drift skip or fix packet) recorded under ${primary}`,
		);
	return {
		status: "ok" as const,
		complete: read.unreadable.length === 0,
		unreadable: [...read.unreadable],
		verifier_skipped: read.verifier_skipped,
		fix_packets: read.fix_packets,
		fix_packet_ratio: read.fix_packet_ratio,
		features: [...read.features],
		escapes: [...read.escapes],
	};
};

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

type Read = ReturnType<typeof readReviews>;

const yieldSection = ({ files, unreadable, findings }: Read) => ({
	status: "ok" as const,
	files,
	complete: unreadable.length === 0,
	unreadable,
	sources: countBySource(findings).map(([source, counts]) => ({
		source,
		findings:
			counts.acted +
			counts["not-acted"] +
			counts.deferred +
			counts.pending +
			counts.unknown,
		acted: counts.acted,
		not_acted: counts["not-acted"],
		deferred: counts.deferred,
		pending: counts.pending,
		unknown: counts.unknown,
		yield: yieldOf(counts),
		...(counts.unique_catches !== undefined
			? { unique_catches: counts.unique_catches }
			: {}),
	})),
});

const triageSection = ({ files, unreadable, findings }: Read) => {
	const count = (tag: string) =>
		findings.filter((finding) => finding.triage === tag).length;
	const mechanism = count("mechanism");
	const patch = count("patch");
	if (mechanism + patch === 0)
		return unavailable(
			`no resolution reads \`fixed — mechanism:\` or \`fixed — patch:\` in ${plural(files, "review file")}`,
		);
	return {
		status: "ok" as const,
		complete: unreadable.length === 0,
		mechanism,
		patch,
		mechanism_percent: Math.round((mechanism * 100) / (mechanism + patch)),
	};
};

const pathPresent = (root: string): boolean => {
	try {
		return lstatSync(root, { throwIfNoEntry: false }) !== undefined;
	} catch {
		// Keep inaccessible paths so readReviews records them in unreadable
		// instead of silently dropping them or aborting odin stats.
		return true;
	}
};

/** The review sections for the review folder `root` (or ordered roots, primary first).
    A `--since` or `--branch` range makes both unavailable, naming the filter: review
    rows carry neither. */
export const reviewSections = (
	root: string | readonly string[],
	range: ReviewRange,
): Sections => {
	const narrowed = unselectable(range);
	if (narrowed) return both(narrowed);
	const roots = typeof root === "string" ? [root] : root;
	const primary = roots[0] ?? "";
	const presentRoots = roots.filter(pathPresent);
	if (presentRoots.length === 0)
		return both(unavailable(`no review folder: ${primary}`));
	const read = readReviews(presentRoots, { tolerateUnreadableRoots: true });
	const diagnostics = read.unreadable.map(
		(detail) => `review-yield: unreadable: ${detail}`,
	);
	if (read.files === 0) {
		const gap =
			read.unreadable.length > 0
				? unavailable(`unreadable review folder: ${read.unreadable[0]}`)
				: unavailable(`no review file under ${primary}`);
		return { reviewYield: gap, triage: gap, escapes: gap, diagnostics };
	}
	return {
		reviewYield: yieldSection(read),
		triage: triageSection(read),
		escapes: escapesSection(presentRoots, primary),
		diagnostics,
	};
};
