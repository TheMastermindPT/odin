// night-intro.mjs: what the night does and does not do, in a few lines, and whether this
// person on this computer has been told. An offer carries it (hooks/offer-night.mjs) until
// Claude reports with `odin night told` that it was shown; the first `odin night on` prints
// it; `odin night --help` always does. The note is an empty file in the person's folder
// (person-dir.mjs). When it cannot be read or written, the introduction comes once more.
//
// Importable: INTRO, isIntroduced, noteIntroduced, introduceOnce.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { personDir } from "./person-dir.mjs";

export const INTRO = Object.freeze([
	"Goes on alone: code, tests, reviews, and commits on branches you approved.",
	"In sessions of odin run it also takes the recommended fix of a finding and the recommended way on, commits on this computer, builds on a slice that is proven and waits for you, and builds up to three slices that you have not approved, each as a trial on its own branch. Each choice stands in the question where you say yes.",
	"Waits for the morning: pushes, pull requests and other GitHub actions, sends to another model, and Claude's questions for you. With --cross, sessions of odin run may send to the second model.",
	"Never: accepts a slice, approves a contract, or takes a product choice that cannot be undone inside its slice.",
	"It guards against an agent's mistakes; it is no lock. Claude Code's own permission prompts can still stop a window.",
	"It uses your usage limit while you sleep, and ends by itself at 08:00, or at the time you give, after 12 hours at most; odin night off ends it at once.",
]);

// The name changes when the night does more than people were told before.
const noteOf = (env, cwd) => join(personDir(env, cwd), "night-introduced-2");

/** Has this person been told? */
export const isIntroduced = (env, cwd) => existsSync(noteOf(env, cwd));

/** Notes that this person has been told: null once the note is there, else why not. */
export const noteIntroduced = (env, cwd) => {
	const note = noteOf(env, cwd);
	let why = "it is not there";
	try {
		mkdirSync(dirname(note), { recursive: true });
		writeFileSync(note, "");
	} catch (error) {
		why = error?.code ?? error?.message;
	}
	return isIntroduced(env, cwd) ? null : `cannot write ${note} (${why})`;
};

/** The introduction the first time this person is told, which is noted, else no line. */
export const introduceOnce = (env, cwd) => {
	if (isIntroduced(env, cwd)) return [];
	noteIntroduced(env, cwd);
	return INTRO;
};
