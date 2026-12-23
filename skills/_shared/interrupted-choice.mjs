// interrupted-choice.mjs: the words of the choices that `odin run` offers before a session
// goes on with a step whose session was interrupted, or goes over uncommitted work that no
// session of the run left (src/run-decision.ts asks them). Such a choice says how a step
// goes on and nothing else, so it never proves an approval or an acceptance (approval.mjs).
//
// Importable: INTERRUPTED_LABELS, UNCOMMITTED_LABELS, interruptedOptions, numbered,
// isStepChoice.

export const INTERRUPTED_LABELS = Object.freeze({
	resume: "Resume the session",
	anew: "Start the step anew",
	notNow: "Not now",
});

/** The choices over uncommitted work, in the order they are asked. */
export const UNCOMMITTED_LABELS = Object.freeze({
	goOn: "Go on over this work",
	finish: "Stop, I finish it first",
});

/** The label of the option `at` (from 0) as it is asked: "1. Resume the session". */
export const numbered = (label, at) => `${at + 1}. ${label}`;

/** The choices, in the order they are asked. */
export const interruptedOptions = (isResumable) =>
	isResumable ? ["resume", "anew"] : ["anew", "notNow"];

const ASKED = new Set([
	...[true, false].flatMap((isResumable) =>
		interruptedOptions(isResumable).map((name, at) =>
			numbered(INTERRUPTED_LABELS[name], at),
		),
	),
	...Object.values(UNCOMMITTED_LABELS).map(numbered),
]);

/** Whether `label`, a picked one, is such a choice word for word. */
export const isStepChoice = (label) => ASKED.has(label);
