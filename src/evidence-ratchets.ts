// evidence-ratchets.ts: the Evidence Card's ratchets judged by the policy at the range's
// merge-base (W4 fix 2 A), counted at the range head. Config and baseline are read at
// both ends (policy-at.ts, ratchet.ts baselineAt); one that cannot be used at either end
// throws. Every merge-base ratchet is counted by its merge-base definition against its
// merge-base baseline, even when the range removed or redefined it; a baseline the
// range raised with a reason is judged against the raised count instead, one raised
// without a reason against the merge-base's. A merge-base ratchet with no merge-base
// entry, and a ratchet only the head configures, are judged against the head baseline,
// so a ratchet is held in the range that adds it. A rule ratchet's rule file is read at
// the end its definition comes from (R1): the merge-base for a merge-base ratchet, the
// head for one the range adds. What the range changed in the policy is listed by the
// policy gate (evidence-policy.ts), never here.

import type { RatchetEntry } from "../skills/_shared/odin-config.mjs";
import type { Range } from "./evidence-range.ts";
import { configAt } from "./policy-at.ts";
import { baselineAt, ratchetRows } from "./ratchet.ts";
import type { Baseline, BaselineEntry, RatchetRow } from "./ratchet-count.ts";

/** The ratchets and the baseline committed at one revision. */
export type Policy = {
	readonly ratchets: readonly RatchetEntry[];
	readonly baseline: Baseline;
};

export const policyAt = (root: string, rev: string): Policy => ({
	ratchets: configAt(root, rev).ratchets,
	baseline: baselineAt(root, rev),
});

/** One merge-base ratchet's baseline entries at both ends. */
type Ends = {
	readonly base: BaselineEntry | undefined;
	readonly head: BaselineEntry | undefined;
};

/** The head entry when the range raised the count, else null. */
export const raisedBy = ({ base, head }: Ends): BaselineEntry | null =>
	base !== undefined && head !== undefined && head.count > base.count
		? head
		: null;

/** The entry a merge-base ratchet is judged against. */
const entryOf = (ends: Ends): BaselineEntry | undefined => {
	if (ends.base === undefined) return ends.head;
	return raisedBy(ends)?.raised_by_reason !== undefined ? ends.head : ends.base;
};

/** The range's ratchets, each counted at head and judged by the merge-base's policy,
    with the count's notes, the rule run timed by `now` when given; null when neither
    end configures any. */
export const rangeRatchets = (
	range: Range,
	now?: () => number,
): { readonly rows: RatchetRow[]; readonly notes: string[] } | null => {
	const base = policyAt(range.root, range.mergeBase);
	const head = policyAt(range.root, range.head);
	if (base.ratchets.length === 0 && head.ratchets.length === 0) return null;
	const known = new Set(base.ratchets.map((r) => r.id));
	const added = head.ratchets.filter((r) => !known.has(r.id));
	const judged = new Map<string, BaselineEntry>();
	const judge = (id: string, entry: BaselineEntry | undefined) => {
		if (entry !== undefined) judged.set(id, entry);
	};
	for (const { id } of base.ratchets)
		judge(
			id,
			entryOf({ base: base.baseline.get(id), head: head.baseline.get(id) }),
		);
	for (const { id } of added) judge(id, head.baseline.get(id));
	// R1: a merge-base ratchet's rule file is read at the merge-base, one the range
	// adds at the head; the files are counted at the head either way.
	const ruleRev = (entry: { readonly id: string }) =>
		known.has(entry.id) ? range.mergeBase : range.head;
	return ratchetRows(
		{
			root: range.root,
			rev: range.head,
			...(now === undefined ? {} : { now }),
		},
		[...base.ratchets, ...added],
		judged,
		ruleRev,
	);
};
