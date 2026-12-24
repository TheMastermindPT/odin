// status-merge.ts: what `odin status` says after a merge of the target solved by hand, in
// the words of `odin next` (hand-merge.ts): the slices' test files it changed, until
// validation, and a full suite that is not set up or whose record is broken. The run that is
// owed is a step, so `odin next` names that one.
//
// Importable: mergeNotes.

import { suiteOwedBy } from "./hand-merge.ts";
import { type NextReads, readNext } from "./next-read.ts";
import { designGate, SliceGate } from "./slice-gate.ts";
import { commitIn } from "./slice-passed.ts";
import type { StatusRead } from "./status-read.ts";
import { newestHandMerge } from "./target-merge.ts";

/** The gates of the work this branch names: its feature, or its flat briefs. */
const gatesOf = (r: NextReads, { observed }: StatusRead): SliceGate[] =>
	observed.feature === null
		? observed.briefs.map(({ file }) => designGate(r, file))
		: [new SliceGate(r, observed.feature)];

/** The notes on the newest such merge of the checked-out branch; none without one. */
export const mergeNotes = (read: StatusRead): readonly string[] => {
	const { root } = read.repo;
	const { feature, briefs } = read.observed;
	if (feature === null && briefs.length === 0) return [];
	const head = commitIn(root, "HEAD");
	if (head === null) return [];
	try {
		if (newestHandMerge(root, head, () => true) === null) return [];
		const r = readNext(root, root, read);
		const notes = new Set<string>();
		for (const gate of gatesOf(r, read))
			suiteOwedBy(gate, head, (text) => {
				notes.add(text);
			});
		return [...notes];
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return [
			`cannot tell what the merge of the target solved by hand kept: ${why}`,
		];
	}
};
