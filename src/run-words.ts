// run-words.ts: what `odin run` (run.ts) says of a wait and of an interrupted session, and
// how long a turn took.
//
// Importable: tookText, fullLine, heldLine, goOnOf, unfinishedText, waysText, wouldText.

import { strangeText, type Unfinished } from "./run-decision.ts";
import { featuresRun } from "./run-limit.ts";
import type { Step } from "./run-log.ts";
import { ASKS_FIRST, answerWith } from "./run-show.ts";
import type { Limited } from "./run-watch.ts";
import type { Places } from "./run-week.ts";

/** `42 s`, or `3 min` from two minutes on. */
export const tookText = (ms: number): string => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

/** The line of a run whose limit reset while no place is free. */
export const fullLine = ({ most, why }: Places): string =>
	`the usage limit has reset, but ${featuresRun(most)} already and ${why}; it goes on when one stops. Stop with Ctrl+C.`;

/** The line of a run that waits between two steps. */
export const heldLine = ({ most, why, until }: Places): string => {
	const [busy, when] =
		until === null
			? [`${featuresRun(most)} already and `, "when there is a place"]
			: ["", `at ${until}`];
	return `${busy}${why}; its last step is done, and the next one starts ${when}. Stop with Ctrl+C.`;
};

/** How the session of `step` may go on after the limit, when it has its prompt. */
export const goOnOf = (step: Step, { isReached }: Limited): string =>
	isReached
		? `${ASKS_FIRST}, or ${answerWith(step, "go on")} to let the same session go on`
		: "";

/** `the session 3f9a1c2e of alpha s1 implement was interrupted (exit 1)`. */
export const unfinishedText = (found: Unfinished): string => {
	const { turn, why, isResumable, strange } = found;
	const { id, label, stage } = turn.step;
	const gone = isResumable
		? ""
		: ", and cannot be resumed: its transcript is gone";
	const others = strange.length === 0 ? "" : `; ${strangeText(strange.length)}`;
	return `the session ${id.slice(0, 8)} of ${label} ${stage} was interrupted (${why})${gone}${others}`;
};

/** The commands for both ways on. Only the hook of a Claude window sees that the developer
    chose to start anew. */
export const waysText = ({ turn, isResumable }: Unfinished): string => {
	const resume = isResumable
		? `To resume it: ${answerWith(turn.step, "go on")}. `
		: "";
	return `${resume}To start the step anew: odin run asks you first, and takes that choice only from a Claude window`;
};

/** What a run would do about an interrupted session that is not to start anew. */
export const wouldText = (
	found: Unfinished,
	way: Unfinished["chosen"],
): string => {
	const { chosen, turn } = found;
	if (way === "resume")
		return `would resume the session ${turn.step.id.slice(0, 8)} of ${turn.step.label} ${turn.step.stage}, ${chosen === null ? "since the night is on" : "as you chose"}`;
	return `${unfinishedText(found)}. ${waysText(found)}`;
};
