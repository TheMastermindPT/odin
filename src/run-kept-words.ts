// run-kept-words.ts: what `odin run --answer-to` says once the answer to a decision is kept
// (run-decision.ts keepDecision), and what comes next.
//
// Importable: keepGiven.

import type { CommandResult } from "./contract.ts";
import {
	isCarriedOut,
	isRuling,
	isToFinish,
	keepDecision,
	NIGHT_CHOICE,
	wayOf,
} from "./run-decision.ts";
import { type GoOn, goOnCommand } from "./run-target.ts";
import type { Repo } from "./status-git.ts";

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

/** Keeps the answer to a decision. What it decides is for the caller to carry out, but
    for how a step goes on, which the next run takes up as it was chosen. */
export const keepGiven = (
	here: Repo,
	answered: Parameters<typeof keepDecision>[1],
): CommandResult => {
	const { id, named } = answered;
	const kept = keepDecision(here, answered);
	const { state } = kept.decision;
	const goOn = goOnCommand(kept.path, here, named);
	const { summary, text, next } = keptWords(kept, goOn);
	return {
		status: "ok",
		exitCode: 0,
		summary,
		data: { stopped: "kept", state, next, id, asked: null, steps: [] },
		text,
		next,
	};
};

/** What is kept, and of which earlier answer it takes the place. */
const keptText = ({ path, decision, choice, earlier }: Kept): string => {
	const instead =
		earlier === null
			? ""
			: `; it takes the place of the earlier "${earlier}", so tell the developer if that is a surprise`;
	return `${decision.label}: the answer to ${decision.id} is kept for ${path}: ${choice}${instead}`;
};

/** The words for a no that does not say what must change: they are asked for at once, while
    the developer is there. */
const wordless = (kept: Kept) => {
	const { decision, choice } = kept;
	const summary = `${keptText(kept)}. It does not say what must be different`;
	const again = `odin run --answer-to=${decision.id} --answer="${choice}: <their words>"`;
	return {
		summary,
		text: `NEEDS WORDS: ${summary}\nAsk the developer now what must be different, and give it with ${again}. Without it no session can make the change, at night neither\n`,
		next: `none (ask the developer what must be different, then ${again})`,
	};
};

/** The words for the answer `kept`, where `goOn` goes on. */
const keptWords = (
	kept: Kept,
	{ command: next, words }: GoOn,
): {
	readonly summary: string;
	readonly text: string;
	readonly next: string;
} => {
	const { path, decision, choice } = kept;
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
	if (kept.isWordless) return wordless(kept);
	const isOurs = state === NIGHT_CHOICE || isCarriedOut(state);
	const then = isOurs
		? `Go on with ${words}, which does it`
		: `Carry it out now, then go on with ${words}`;
	const summary = keptText(kept);
	return { summary, text: `KEPT: ${summary}\n${then}\n`, next };
};
