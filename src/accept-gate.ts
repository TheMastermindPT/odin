// accept-gate.ts: what `odin accept` asks of the proof record before a slice is accepted
// at a commit, by the judgement `odin next` makes of a built slice: the contracts, commits
// and bases of slice-gate.ts, and for each a passing preflight with every red and pin it
// lists proven (next-state.ts missingOf); after a merge of the target solved by hand the
// full suite too (hand-merge.ts). What decides nothing but should be told (a proof of no
// planned test, a line that cannot be read) is in `notes`. The record is the
// repository's, not the worktree's: a proof made in any worktree counts. One that cannot
// be told at all is an Unsure, thrown, never a pass.
//
// The developer may accept without a proof that cannot be made here, or whose test passes
// without the slice's code, fails on its commit, or was red in rows Odin cannot tell to be
// its own (`--unproven`), only by answering the question this module
// writes: it names the feature, the slice, the commit, what is missing and why. Its header is
// an id made of all that (bound-question.mjs), so its answer counts from a window in any
// worktree, and for nothing else: an ordinary "Accept" never does, nor a yes given for
// another commit, contract or gap, or before the contract was approved.
//
// The words of the question are waiver-text.ts's, the list it names when it is long
// waiver-list.ts's.
//
// Importable: missingAt, waiverQuestion, waivedBy.

import type { HumanYes, Unproven } from "../skills/_shared/acceptance.mjs";
import { printedFor, provenanceFor } from "../skills/_shared/approval.mjs";
import {
	type Question,
	waiveQuestion,
} from "../skills/_shared/bound-question.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { SUITE_PROOF, suiteOwedBy } from "./hand-merge.ts";
import { type NextReads, readNext } from "./next-read.ts";
import {
	keptText,
	type Missing,
	missingOf,
	short,
	unsure,
} from "./next-state.ts";
import { choiceStop, type NightAsk, nightNotes } from "./night-notes.ts";
import type { Rev } from "./packet-types.ts";
import { workUnder } from "./record-commits.ts";
import { SliceGate } from "./slice-gate.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { type WaiverPlace, waiverTexts } from "./waiver-text.ts";

/** A slice file (absolute) to accept at a commit (a full id), the worktree the call is
    judged in, and the folder it was typed in. */
export type AcceptPlace = {
	readonly file: string;
	readonly commit: string;
	readonly worktree: string;
	readonly cwd: string;
	/** The hash of the contract that holds now. */
	readonly hash: string;
	/** When the contract that holds now was approved (ms), if that is told. */
	readonly approvedAt: number | undefined;
	/** The proofs it was accepted without before a review fix voided that, which are not
	    asked for again. */
	readonly kept?: Unproven | undefined;
	/** What the proofs cannot settle and the developer must see before they accept, `kept`
	    in words among it (missingAt gives it). */
	readonly decisionNotes?: readonly string[];
	/** The folder for the lists that a long question names (missingAt gives it). */
	readonly lists: string;
	/** False when only a fix round was judged (missingAt gives it). */
	readonly isWhole?: boolean;
};

type Asked = Omit<AcceptPlace, "kept" | "decisionNotes" | "lists" | "isWhole">;

/** The folder of the repository for the lists that a long question names. */
const LISTS = "odin/unproven";

/** The feature and index of the slice file, as status reads it. */
const sliceAt = (r: NextReads, { file }: Asked) => {
	const wanted = realPosix(file);
	const { features } = r.read.parts;
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	for (const feature of all) {
		const index = feature.slices.findIndex(
			(s) => realPosix(r.abs(s.file)) === wanted,
		);
		if (index !== -1) return { feature, index };
	}
	throw unsure(
		`cannot tell which proofs ${file} owes: odin status in ${r.root} reads no such slice`,
		"run odin accept in a worktree whose odin status shows the slice",
	);
};

/** The note on what the slice `id` was accepted without before. */
const keptNotes = (
	id: string | undefined,
	kept: Unproven | undefined,
): readonly string[] =>
	kept === undefined ? [] : [`${id} was ${keptText(kept)}.`];

/** Every proof the slice at `place` still owes before it is accepted there, those it was
    accepted without before, and what to tell beside it (`decisionNotes` for the developer
    who accepts); throws an Unsure when that cannot be told. */
export const missingAt = (
	place: Asked,
): {
	readonly owed: Missing[];
	readonly kept: Unproven | undefined;
	/** Why no yes may be recorded yet: a product choice of the night waits. */
	readonly stop: string | null;
	readonly notes: readonly string[];
	readonly decisionNotes: readonly string[];
	readonly lists: string;
	/** Whether the slice's own contracts were judged, not a fix round alone. */
	readonly isWhole: boolean;
} => {
	const r = readNext(place.worktree, place.cwd);
	const { feature, index } = sliceAt(r, place);
	const gate = new SliceGate(r, feature);
	const isAgain = (feature.slices[index]?.acceptance?.commit ?? null) !== null;
	const judged = gate.judged(index, place.commit);
	const owed = judged.flatMap((built) =>
		missingOf(r.sliceLook, built, isAgain),
	);
	const suite = missingSuite(gate, place.commit);
	const kept = gate.keptGap(index, place.commit);
	const told = keptNotes(feature.slices[index]?.id, kept);
	const night = nightAsk(r, feature, index, place.commit);
	const toJudge = [...nightNotes(night), ...told, ...r.decisionNotes];
	return {
		owed: [...owed, ...suite],
		kept,
		stop: choiceStop(night),
		notes: [...r.notes],
		decisionNotes: [...new Set(toJudge)],
		lists: `${realPosix(r.commonDir)}/${LISTS}`,
		isWhole: judged.some(({ isFix }) => isFix !== true),
	};
};

const nightAsk = (
	{ commonDir, root, home }: NextReads,
	feature: FeatureView,
	index: number,
	tip: string,
): NightAsk => {
	const slices = feature.slices.slice(index, index + 1);
	return { commonDir, root, home, feature, slices, tip };
};

/** The full suite a merge of the target solved by hand still owes at `commit`, or above it
    where only Odin's own records follow (hand-merge.ts). */
const missingSuite = (gate: SliceGate, commit: Rev): Missing[] => {
	const { root, head } = gate.r;
	const isHead =
		head !== null && workUnder(root, head) === workUnder(root, commit);
	const suite = suiteOwedBy(gate, isHead ? head : commit);
	if (suite === null) return [];
	const { isRed, run, why } = suite;
	return [
		{
			what: why,
			name: SUITE_PROOF,
			run: isRed || isHead ? run : `with ${short(commit)} checked out: ${run}`,
			waivable: isRed ? "failed" : "unmade",
		},
	];
};

/** The question the developer answers to accept without `missing`, and what it covers. */
export const waiverQuestion = (
	place: WaiverPlace & { readonly hash: string },
	missing: readonly Missing[],
	why: string,
) => {
	const { file: artifact, hash, commit } = place;
	const { question: text, gap } = waiverTexts(place, missing, why);
	return waiveQuestion({ artifact, hash, commit, gap }, text);
};

/** The yes to that question, or why there is none and the question to ask, null where asking
    changes nothing. */
export type WaiverAnswer =
	| { readonly answer: HumanYes }
	| {
			readonly answer: null;
			readonly note: string;
			readonly question: Question | null;
	  };

/** What the developer answered to the very question about `missing` and `why`, in any
    worktree, by the rules of every question that Odin prints (approval.mjs provenanceFor).
    A yes given before the contract was approved was about the contract before, and so was
    one whose question was asked before that. */
export const waivedBy = (
	place: AcceptPlace,
	missing: readonly Missing[],
	why: string,
): WaiverAnswer => {
	const { file, worktree, approvedAt = 0 } = place;
	const asked = waiverQuestion(place, missing, why);
	const found = provenanceFor(file, worktree, {
		kind: "waive",
		slice: asked.items[0],
		asked: () => asked,
	});
	const { provenance, question_at = null, note, question } = found;
	if (provenance === null)
		return { answer: null, note: note ?? "", question: question ?? null };
	const { asked_at: at, session_id, questions } = provenance;
	if (Date.parse(question_at ?? at) >= approvedAt)
		return { answer: { at, session_id, questions, question_at } };
	return {
		answer: null,
		note: "the contract was approved again after that question was asked: ask the question given here",
		question: printedFor(file, worktree, asked),
	};
};
