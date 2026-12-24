// hand-merge.ts: what a slice owes after a merge of the target that a person solved by
// hand. Such a merge can lose what the slice built, and no proof made before it says so;
// nor does a new red, since a test is red without the code whoever took it away. So a
// slice whose write-set or tests the hand-made edits touch owes one run that is red on the
// target's side of the merge and green on the merge, or on a commit above it (a repair):
// `odin reprove-red --shadow two-sided`, a refactor pin's on the merge itself. A slice's
// tests are one run where one runner takes them; a fix round made before the merge has its
// own. Only the newest such merge counts: green there says the ones before it are whole.
//
// `odin next` asks for it of every slice before it goes on, accepted ones too, whose
// acceptance stays; `odin accept` when the commit holds the merge (accept-gate.ts). A
// clean merge owes nothing. Nor does one solved by hand in no file of a slice before it: it
// is named in a note, and deep-review and validation read it.
//
// Importable: mergeOwed, mergeOwing, tipOver.

import type { NextReads } from "./next-read.ts";
import {
	type Built,
	judgeBuilt,
	type SliceLook,
	type Step,
	short,
} from "./next-state.ts";
import type { Rev } from "./packet-types.ts";
import { workUnder } from "./record-commits.ts";
import type { Contract, Owing, SliceGate } from "./slice-gate.ts";
import { type HandMerge, handTargetMerges } from "./target-merge.ts";

/** Slice `index` of the gate's feature, and the commits looked at: past `from`, where its
    work starts or it is accepted, up to `tip`. */
type Place = {
	readonly index: number;
	readonly from: Rev;
	readonly tip: Rev;
};

/** The edited files of `merge` that are slice `index`'s. */
const touchedBy = (gate: SliceGate, index: number, merge: HandMerge) => {
	const file = gate.feature.slices[index]?.file;
	return file === undefined ? [] : gate.r.sliceFilesIn(file, merge.files);
};

/** True when the work of slice `index`, accepted or with a preflight, is under `merge`. */
const isBefore = (gate: SliceGate, index: number, { sha }: HandMerge) => {
	const slice = gate.feature.slices[index];
	if (slice === undefined) return false;
	const accepted = slice.acceptance?.commit;
	const known = [
		...(accepted ? [accepted] : []),
		...gate.ownRan(slice).map((p) => p.commit),
	];
	return known.some((commit) => gate.r.reaches(commit, sha));
};

const noteUntouched = (gate: SliceGate, merge: HandMerge): void => {
	const isTouched = [...gate.feature.slices.keys()].some(
		(j) => isBefore(gate, j, merge) && touchedBy(gate, j, merge).length > 0,
	);
	if (!isTouched)
		gate.r.notes.add(
			`merge ${short(merge.sha)} of the target was solved by hand in ${merge.files.join(", ")}, no file of a slice before it: it owes no run, and deep-review and validation read it`,
		);
};

/** The newest merge at `place` with edits in the slice's files, and those files. */
const newestMerge = (
	gate: SliceGate,
	{ index, from, tip }: Place,
): HandMerge | null => {
	for (const merge of handTargetMerges(gate.r.root, { base: from, tip })) {
		const files = touchedBy(gate, index, merge);
		if (files.length > 0) return { ...merge, files };
		noteUntouched(gate, merge);
	}
	return null;
};

/** The slice's own contracts and those of the fix rounds made before `merge`. */
const contractsAt = (
	gate: SliceGate,
	{ index, from }: Place,
	{ sha }: HandMerge,
): Contract[] => {
	const slice = gate.feature.slices[index];
	if (slice === undefined) return [];
	const commits = gate.commitsOf(slice, { base: from, candidate: sha });
	const fixes = new Set(commits.map((c) => gate.fixOf(c)));
	return [
		...gate.own(slice),
		...gate.roundsOf(slice).filter((c) => fixes.has(c)),
	];
};

/** `contract` with the run it owes after `merge`, or none when one is on record at the
    merge or above it, up to `tip`. It is asked for at the merge; once that one did not
    hold, at the work on top of it. */
const owedBy = (
	gate: SliceGate,
	contract: Contract,
	{ merge, tip, look }: { merge: HandMerge; tip: Rev; look: SliceLook },
): Built[] => {
	const { r } = gate;
	const { sha, theirs, files } = merge;
	const at = (candidate: Rev): Built => ({
		...gate.built(contract, { base: theirs, candidate }),
		merge: { sha, files },
	});
	const stepAt = (commit: Rev): Step | null => judgeBuilt(look, at(commit));
	const isProven = gate
		.provenAt(contract)
		.filter((commit) => r.reaches(sha, commit) && r.reaches(commit, tip))
		.some((commit) => stepAt(commit) === null);
	if (isProven) return [];
	const step = stepAt(sha);
	if (step === null) return [];
	const work = workUnder(r.root, tip);
	const isRepaired = work !== sha && r.reaches(sha, work);
	return [at(step.state !== "red-owed" && isRepaired ? work : sha)];
};

/** What slice `index` owes after the merges at `place` (see the header), each a contract
    judged on the merge by judgeBuilt and missingOf; `look` reads its proofs. */
export const mergeOwed = (
	gate: SliceGate,
	place: Place,
	look: SliceLook = gate.r.sliceLook,
): Built[] => {
	if (place.from === "") return [];
	const merge = newestMerge(gate, place);
	if (merge === null) return [];
	const { tip } = place;
	return contractsAt(gate, place, merge).flatMap((contract) =>
		owedBy(gate, contract, { merge, tip, look }),
	);
};

/** The first step slice `index` owes after them, or null. */
export const mergeOwing = (gate: SliceGate, place: Place): Owing | null => {
	for (const built of mergeOwed(gate, place)) {
		const step = judgeBuilt(gate.r.sliceLook, built);
		if (step !== null) return { step, built };
	}
	return null;
};

/** The commit the work above `commit` is looked at up to: HEAD, when it holds that, else
    the head of the slice's build branch, else `commit` itself. */
export const tipOver = (
	r: NextReads,
	commit: Rev,
	branch: string | undefined,
): Rev => {
	const heads = [r.head, r.commitOf(`refs/heads/${branch ?? ""}`)];
	return heads.find((h) => h !== null && r.reaches(commit, h)) ?? commit;
};
