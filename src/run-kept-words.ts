// run-kept-words.ts: what `odin run --answer-to` says once the answer to a decision is kept
// (run-decision.ts keepDecision), and what comes next.
//
// Importable: keptWords.

import {
	isCarriedOut,
	isRuling,
	isToFinish,
	type keepDecision,
	NIGHT_CHOICE,
	wayOf,
} from "./run-decision.ts";
import type { GoOn } from "./run-target.ts";

type Kept = ReturnType<typeof keepDecision>;

/** Why the label `choice` leaves its decision open, or null when it does not. */
const openWhy = ({ decision, choice }: Kept): string | null => {
	const { state } = decision;
	if (state === NIGHT_CHOICE)
		return isRuling(decision, choice)
			? null
			: "neither keeps the choice of the night nor turns it round";
	const isOpen = isCarriedOut(state) && wayOf(decision, choice) === null;
	return isOpen ? "does not say how the step goes on" : null;
};

/** The words for the answer `kept`, where `goOn` goes on. */
export const keptWords = (
	kept: Kept,
	{ command: next, words }: GoOn,
): {
	readonly summary: string;
	readonly text: string;
	readonly next: string;
} => {
	const { path, decision, choice, earlier } = kept;
	const { id, label, state } = decision;
	if (isToFinish(decision, choice)) {
		const summary = `${label}: as the developer chose, nothing starts in ${path}; odin run asks again while that work is uncommitted`;
		return {
			summary,
			text: `STOPPED: ${summary}\n`,
			next: `none (the developer finishes the uncommitted work in ${path} first)`,
		};
	}
	const why = openWhy(kept);
	if (why !== null) {
		const summary = `${label}: "${choice}" ${why}, so ${id} is still open, and odin run asks it again`;
		return { summary, text: `NO CHOICE: ${summary}\n`, next };
	}
	if (kept.done !== null) {
		const summary = `${label}: as the developer chose, ${kept.done}`;
		const text = `DONE: ${summary}\nIts contract still waits for them: revise it, or defer the slice, as they say\n`;
		return { summary, text, next };
	}
	const isOurs = state === NIGHT_CHOICE || isCarriedOut(state);
	const then = isOurs
		? `Go on with ${words}, which does it`
		: `Carry it out now, then go on with ${words}`;
	const instead =
		earlier === null
			? ""
			: `; it takes the place of the earlier "${earlier}", so tell the developer if that is a surprise`;
	const summary = `${label}: the answer to ${id} is kept for ${path}: ${choice}${instead}`;
	return { summary, text: `KEPT: ${summary}\n${then}\n`, next };
};
