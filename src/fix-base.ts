// fix-base.ts: where the work of a slice starts when an earlier slice was accepted again
// after a deep-review fix. The commit of the slice just before it is then older than the
// fix, and a fix commit of the earlier work is not the new slice's: its base is the newest
// commit an earlier slice was accepted at, as long as nothing but fix commits, Odin's own
// records (record-commits.ts) and what a merge of the target brought in lies between. Any
// other commit there may be the slice's own, so the older base stays and it is judged.
// `odin next` and `odin accept` (slice-gate.ts, next-walk.ts) and a bare `odin preflight`
// (call-context.ts) read the one rule.
//
// Importable: pastFixes, acceptedBefore.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { commitsIn } from "../skills/_shared/commit-marks.mjs";
import type { AbsPath, Rev } from "./packet-types.ts";
import { isRecordCommit } from "./record-commits.ts";
import type { SliceView } from "./status-artifacts.ts";
import { isTargetWork } from "./target-merge.ts";

type Start = {
	readonly base: Rev;
	readonly candidate: Rev;
	/** The commits the slices before it are accepted at. */
	readonly accepted: readonly Rev[];
};

/** The accepted commits of the slices before `index`. */
export const acceptedBefore = (
	slices: readonly Pick<SliceView, "acceptance">[],
	index: number,
): Rev[] =>
	slices.slice(0, index).flatMap(({ acceptance }) => {
		const commit = acceptance?.state === "accepted" ? acceptance.commit : null;
		return commit === null ? [] : [commit];
	});

/** `start.base`, or the newest accepted commit on the way to the candidate that only the
    fixes of earlier work lead to. */
export const pastFixes = (root: AbsPath, start: Start): Rev => {
	const { candidate, accepted } = start;
	const isOnWay = (from: Rev, to: Rev): boolean =>
		from !== to &&
		isAncestor(root, from, to) &&
		isAncestor(root, to, candidate);
	const isOnlyFixes = (from: Rev, to: Rev): boolean =>
		commitsIn(root, from, to).every(
			({ sha, reviews }) =>
				reviews.length > 0 ||
				isRecordCommit(root, sha) ||
				isTargetWork({ root, commit: sha }, candidate),
		);
	return accepted.reduce(
		(last, sha) => (isOnWay(last, sha) && isOnlyFixes(last, sha) ? sha : last),
		start.base,
	);
};
