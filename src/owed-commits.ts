// owed-commits.ts: whether a commit made after the developer accepted a slice brings the
// slice's own proofs back, when a deep-review fix voids that acceptance. The rule:
//
//   A commit that changes a file of the slice, one its write-set names or a test file its
//   contract names, a pinned one too, owes the slice's proofs, unless
//     - it is a fix commit whose round has a contract, which is judged by itself; or
//     - it lies in a range that a passing preflight of another slice judged, by the
//       contract of that slice as it holds now, and either has the `Odin-Slice:` trailer of
//       that slice, or changes no file of this one that the other's write-set leaves out.
//   A commit with the slice's own trailer owes them always, and so does a fix commit that
//   no contract names. What a merge of the target brought in is not asked about here.
//
// A trailer alone is no evidence: a commit made after its slice was judged, or amended
// since, was seen by nothing. Nor is it that another slice was accepted later, or that its
// preflight passed over a file only this slice names. When it cannot be told, the proofs
// are owed.
//
// Importable: owesProofs, Judge.

import { type RangeCommit, reviewOf } from "../skills/_shared/commit-marks.mjs";
import type { WriteSet } from "./acceptance-fixes.ts";
import type { Rev } from "./packet-types.ts";

/** What is known of one slice. */
type Known = {
	/** True for a commit with the slice's trailer. */
	readonly hasTrailer: (sha: Rev) => boolean;
	readonly writeSet: WriteSet;
};

/** What tells whose a commit is. */
export type Judge = {
	readonly slice: Known;
	readonly others: readonly (Known & {
		/** True for a commit in a range that a passing preflight of the slice judged, by its
		    contract as it holds now. */
		readonly isInRange: (sha: Rev) => boolean;
	})[];
	/** True for a fix commit whose round has a contract. */
	readonly isFixJudged: (commit: RangeCommit) => boolean;
};

/** Whether `commit` brings the slice's proofs back (see the header). */
export const owesProofs = (
	{ slice, others, isFixJudged }: Judge,
	commit: RangeCommit,
): boolean => {
	if (reviewOf(commit) !== null) return !isFixJudged(commit);
	const { sha } = commit;
	if (slice.hasTrailer(sha)) return true;
	const touched = slice.writeSet.touchedBy(sha);
	if (touched.length === 0) return false;
	return !others.some(
		(other) =>
			other.isInRange(sha) &&
			(other.hasTrailer(sha) || touched.every(other.writeSet.names)),
	);
};
