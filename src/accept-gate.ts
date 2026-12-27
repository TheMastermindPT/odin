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
// writes: it names the feature, the slice, the commit, what is missing and why; the cycle
// hook keeps the sha256 of the text that was asked, and only that text with that answer
// counts. An ordinary "Accept" never does, nor a yes given for another commit. The answer
// may be the worktree's or the main checkout's (odin#103): the newest answer of the two
// decides, whatever it is about, and only one given since the contract was approved. A yes
// does not outlive a newer answer that `odin run --answer-to` moved to another worktree.
//
// The words of the question are waiver-text.ts's, the list it names when it is long
// waiver-list.ts's.
//
// Importable: missingAt, waiverQuestion, waivedBy.

import { createHash } from "node:crypto";
import type { Unproven } from "../skills/_shared/acceptance.mjs";
import type { LastAnswer } from "../skills/_shared/approval.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { SUITE_PROOF, suiteOwedBy } from "./hand-merge.ts";
import {
	type HumanAnswer,
	humanAnswerAt,
	mainAnswerAt,
	movedAnswersAt,
} from "./human-answer.ts";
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

const WITHOUT = "Accept without proof";

/** The question the developer answers to accept without `missing`, as AskUserQuestion
    takes it. */
export const waiverQuestion = (
	place: WaiverPlace,
	missing: readonly Missing[],
	why: string,
) => ({
	header: "No proof",
	question: waiverTexts(place, missing, why).question,
	options: [
		{
			label: WITHOUT,
			description: "The gap and this reason are kept in the acceptance record.",
		},
		{ label: "Do not accept", description: "The slice stays open." },
	],
});

/** The answer found, if any. Throws when it cannot be read. */
const usableIn = (found: HumanAnswer): readonly LastAnswer[] => {
	if (found.kind === "problem") throw new Error(found.problem);
	return found.kind === "usable" ? [found.last] : [];
};

/** Whether an answer, of which only the questions asked here are left, says yes to them. */
const isYes = ({ questions }: Pick<LastAnswer, "questions">): boolean =>
	questions.length > 0 && questions.every(({ answer }) => answer === WITHOUT);

const sha256 = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

/** The human answer that says yes to the very question about `missing` and `why`, as it is
    asked now or as an older odin asked it (waiver-text.ts), or null: the newest answer of
    the worktree and of the main checkout, whose window may drive the worktree. Each window
    keeps only its last answer, so a newer one to anything else (a contract approved since,
    changes asked for, a no that it replaced) ends an older yes: the question is asked
    again. So does the approval of the contract, which may leave no answer of its own: a yes
    given before it was about the contract before. Of two given at once, both must say yes.
    An answer that `odin run` moved out of its window to another worktree since then ends
    the yes too: it took the place of what that window had, which may have been a no.
    Throws when one of them cannot be read. */
export const waivedBy = (
	place: AcceptPlace,
	missing: readonly Missing[],
	why: string,
): LastAnswer | null => {
	const { file, worktree, approvedAt } = place;
	const now = Date.now();
	const { question, older } = waiverTexts(place, missing, why);
	const asked = [question, older].map(sha256);
	const answers = [humanAnswerAt, mainAnswerAt].flatMap((read) =>
		usableIn(read(file, worktree, now)),
	);
	const newest = Math.max(...answers.map(({ at }) => Date.parse(at)));
	if (approvedAt !== undefined && newest < approvedAt) return null;
	const last = answers
		.filter(({ at }) => Date.parse(at) === newest)
		.map((one) => ({
			...one,
			questions: one.questions.filter((q) => asked.includes(q.question_sha256)),
		}));
	const [yes] = last;
	if (yes === undefined || !last.every(isYes)) return null;
	const isOver = movedAnswersAt(file, worktree).some(
		({ at }) => Date.parse(at) >= newest,
	);
	return isOver ? null : yes;
};
