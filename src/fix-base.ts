// fix-base.ts: where the work of a slice starts when a deep-review fix of earlier work came
// after the commit the slice before it was accepted at. A fix commit of the earlier work is
// not the new slice's, whether the slices it changed were accepted again yet or not. So its
// base is the newest commit an earlier slice was accepted at, or, when the developer
// accepted every earlier slice once (status-artifacts.ts stoodCommit), the newest fix
// commit, as long as nothing but fix commits, Odin's own records (record-commits.ts) and
// what a merge of the target brought in lies between. Any other commit there may be the
// slice's own, so the older base stays and it is judged. `odin next` and `odin accept`
// (slice-gate.ts, next-walk.ts) and a bare `odin preflight` (call-context.ts) read the one
// rule.
//
// Importable: pastFixes, workBefore.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import {
	commitsIn,
	type RangeCommit,
} from "../skills/_shared/commit-marks.mjs";
import type { AbsPath, Rev } from "./packet-types.ts";
import { isRecordCommit } from "./record-commits.ts";
import { type SliceView, stoodCommit } from "./status-artifacts.ts";
import { broughtIn } from "./target-merge.ts";

/** What stands before a slice. */
type Before = {
	/** The commits the slices before it were accepted at. */
	readonly accepted: readonly Rev[];
	/** True when the developer accepted every one of them, whatever a fix voids since: the
	    fix commits that follow are then none of the slice's. */
	readonly isAllStood?: boolean;
};

type Start = Before & { readonly base: Rev; readonly candidate: Rev };

/** What stands before the slice at `index`. */
export const workBefore = (
	slices: readonly Pick<SliceView, "acceptance">[],
	index: number,
): Required<Before> => {
	const stood = slices.slice(0, index).map((slice) => stoodCommit(slice));
	const accepted = stood.flatMap((commit) => (commit === null ? [] : [commit]));
	return { accepted, isAllStood: accepted.length === stood.length };
};

const isFix = ({ reviews }: RangeCommit): boolean => reviews.length > 0;

/** The commits of `base..candidate` in order, but those that a merge of the target brought
    in: one of them may be another feature's fix. */
const ownCommits = (root: AbsPath, base: Rev, candidate: Rev) => {
	const isTheirs = broughtIn(root, { base, tip: candidate });
	return commitsIn(root, base, candidate, ["--topo-order"]).filter(
		({ sha }) => !isTheirs(sha),
	);
};

/** The newest fix commit that only fixes and Odin's own records lead to after `base`, or
    `base`. */
const newestFix = (root: AbsPath, base: Rev, candidate: Rev): Rev => {
	let last = base;
	for (const commit of ownCommits(root, base, candidate)) {
		if (isFix(commit)) last = commit.sha;
		else if (!isRecordCommit(root, commit.sha)) break;
	}
	return last;
};

/** `start.base`, or the newest accepted or fix commit on the way to the candidate that
    only the fixes of earlier work lead to. */
export const pastFixes = (root: AbsPath, start: Start): Rev => {
	const { candidate, accepted, isAllStood = false } = start;
	const isTheirs = broughtIn(root, { base: start.base, tip: candidate });
	const isPassed = (commit: RangeCommit): boolean =>
		isFix(commit) || isRecordCommit(root, commit.sha) || isTheirs(commit.sha);
	const isOnWay = (from: Rev, to: Rev): boolean =>
		from !== to &&
		isAncestor(root, from, to) &&
		isAncestor(root, to, candidate);
	const base = accepted.reduce(
		(last, sha) =>
			isOnWay(last, sha) && commitsIn(root, last, sha).every(isPassed)
				? sha
				: last,
		start.base,
	);
	return isAllStood ? newestFix(root, base, candidate) : base;
};
