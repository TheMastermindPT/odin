// slice-candidate.ts: the one rule for which commit is an unfinished slice's candidate,
// shared by `odin next` (the `--candidate` of the preflight it names, so the `--commit`
// of preflight's reprove lines) and `odin reprove-red --slice-file` (which refuses a
// commit that is not the named slice's). The candidate of slice `i` is the head of its
// build branch, unless later unfinished slices share that branch: then it is the commit
// of the slice's newest preflight line in the branch's history; with none, the head,
// unless a later sharing slice has a preflight line (then it cannot be told).
//
// Importable: sliceCandidate, CandidateReads, Candidate.

import type { SliceView } from "./status-artifacts.ts";

/** What the rule reads: a feature's slices, in file order, and its proof. */
export type CandidateReads = {
	readonly feature: string;
	readonly slices: readonly SliceView[];
	/** The Test Contract id of a slice, or null. */
	readonly contractOf: (slice: SliceView) => string | null;
	/** The preflight lines of the contract, newest first. */
	readonly preflightsOf: (
		feature: string,
		contract: string,
	) => readonly { readonly commit: string }[];
	/** True when `commit` is `tip` or in its history. */
	readonly reaches: (commit: string, tip: string) => boolean;
};

/** Slice `at` of the reads, the head of its build branch and its contract. */
type At = {
	readonly index: number;
	readonly head: string;
	readonly contract: string;
};

export type Candidate = { readonly sha: string } | { readonly why: string };

const isOpen = (slice: SliceView): boolean =>
	slice.acceptance?.state !== "accepted";

/** The candidate of slice `at.index` (see the header), or why it cannot be told. */
export const sliceCandidate = (reads: CandidateReads, at: At): Candidate => {
	const slice = reads.slices[at.index] as SliceView;
	const sharing = reads.slices
		.slice(at.index + 1)
		.filter((s) => s.build_branch === slice.build_branch && isOpen(s));
	if (sharing.length === 0) return { sha: at.head };
	const own = reads
		.preflightsOf(reads.feature, at.contract)
		.find((p) => reads.reaches(p.commit, at.head));
	if (own !== undefined) return { sha: own.commit };
	const later = sharing.some((s) => {
		const id = reads.contractOf(s);
		return id !== null && reads.preflightsOf(reads.feature, id).length > 0;
	});
	if (!later) return { sha: at.head };
	return {
		why: `cannot tell which commit of ${slice.build_branch} is slice ${slice.id}'s: a later slice has a preflight line and ${slice.id} has none`,
	};
};
