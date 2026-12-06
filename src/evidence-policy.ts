// evidence-policy.ts: every policy change a range makes, as the Evidence Card's `policy`
// gate items (evidence-gates.ts policyGate). Config and baseline are read at both ends
// (evidence-ratchets.ts policyAt); one that cannot be used at either end throws. A rule
// ratchet whose config is unchanged but whose rule file's committed blob differs
// between the merge-base and the head is `ratchet rule changed in this range: <id>`.

import type { RatchetEntry } from "../skills/_shared/odin-config.mjs";
import type { Range } from "./evidence-range.ts";
import { type Policy, policyAt, raisedBy } from "./evidence-ratchets.ts";
import { type Outcome, outcome } from "./evidence-types.ts";
import { objectAt } from "./git-rev.ts";
import { maturityAt } from "./policy-at.ts";

/** What a ratchet counts: its pattern, or the rule file it runs. */
const countedBy = (ratchet: RatchetEntry): string =>
	"pattern" in ratchet ? `pattern:${ratchet.pattern}` : `rule:${ratchet.rule}`;

const sameDefinition = (a: RatchetEntry, b: RatchetEntry): boolean =>
	countedBy(a) === countedBy(b) &&
	a.paths.length === b.paths.length &&
	a.paths.every((glob, i) => glob === b.paths[i]);

/** What the range did to the maturity: raising it passes, lowering it is in doubt. */
const maturityChange = (range: Range): Outcome[] => {
	const { lowered, note } = maturityAt(range.root, range);
	if (note === null) return [];
	return [outcome(lowered === null ? "passed" : "uncertain", note)];
};

/** True when a rule ratchet's rule file is the same blob at both ends of `range`. */
const sameRuleFile = (range: Range, ratchet: RatchetEntry): boolean => {
	if (!("rule" in ratchet)) return true;
	const at = (rev: string) =>
		objectAt({ root: range.root, rev, path: ratchet.rule });
	return at(range.mergeBase) === at(range.head);
};

/** What the range did to one merge-base ratchet's definition, or nothing. */
const definitionChange = (
	range: Range,
	ratchet: RatchetEntry,
	head: Policy,
): Outcome[] => {
	const now = head.ratchets.find((r) => r.id === ratchet.id);
	if (now === undefined)
		return [
			outcome("uncertain", `ratchet removed in this range: ${ratchet.id}`),
		];
	if (!sameDefinition(ratchet, now))
		return [
			outcome(
				"uncertain",
				`ratchet config changed in this range: ${ratchet.id}`,
			),
		];
	if (sameRuleFile(range, ratchet)) return [];
	return [
		outcome("uncertain", `ratchet rule changed in this range: ${ratchet.id}`),
	];
};

/** Said after a raise's reason when the merge-base entry already gave the same one:
    the range raised the count again without a reason of its own. */
const CARRIED_REASON = "(reason carried from the merge-base)";

/** What the range did to one configured ratchet's baseline entry, or nothing. */
const baselineChange = (
	id: string,
	{ base, head }: { readonly base: Policy; readonly head: Policy },
): Outcome[] => {
	const ends = { base: base.baseline.get(id), head: head.baseline.get(id) };
	if (ends.base === undefined) return [];
	if (ends.head === undefined)
		return head.ratchets.some((r) => r.id === id)
			? [outcome("failed", `baseline removed in this range: ${id}`)]
			: [];
	const raised = raisedBy(ends);
	if (raised === null) return [];
	const rise = `${id} ${ends.base.count} -> ${raised.count}`;
	const reason = raised.raised_by_reason;
	if (reason === undefined)
		return [
			outcome(
				"failed",
				`baseline raised in this range without a reason: ${rise}`,
			),
		];
	const carried =
		reason === ends.base.raised_by_reason ? ` ${CARRIED_REASON}` : "";
	return [
		outcome(
			"uncertain",
			`baseline raised in this range: ${rise}, reason: ${reason}${carried}`,
		),
	];
};

/** Every policy change `range` makes, in order: maturity, then each ratchet's baseline
    and definition (merge-base ratchets first, then those only the head configures). */
export const policyChanges = (range: Range): Outcome[] => {
	const ends = {
		base: policyAt(range.root, range.mergeBase),
		head: policyAt(range.root, range.head),
	};
	const known = new Set(ends.base.ratchets.map((r) => r.id));
	const added = ends.head.ratchets.filter((r) => !known.has(r.id));
	return [
		...maturityChange(range),
		...ends.base.ratchets.flatMap((ratchet) => [
			...baselineChange(ratchet.id, ends),
			...definitionChange(range, ratchet, ends.head),
		]),
		...added.flatMap((ratchet) => baselineChange(ratchet.id, ends)),
	];
};
