// night-intro.mjs: what the night does and does not do, in five lines, and whether this
// person on this computer has been told. The first offer (hooks/offer-night.mjs) or the
// first `odin night on` tells it, whichever comes first; `odin night --help` always does.
// The note is an empty file in the person's folder (person-dir.mjs). When it cannot be
// read or written, the introduction only comes once more.
//
// Importable: INTRO, introduceOnce.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { personDir } from "./person-dir.mjs";

export const INTRO = Object.freeze([
	"Goes on alone: code, tests, reviews, and commits on branches you approved.",
	"Waits for the morning: pushes, pull requests, everything that leaves this computer, and every question for you.",
	"Never: accepts a slice, approves a contract or decides a question for you.",
	"It guards against an agent's mistakes; it is no lock. It uses your usage limit while you sleep.",
	"It ends by itself at 08:00, or at the time you give, after 12 hours at most; odin night off ends it at once.",
]);

/** The introduction the first time this person is told, else no line. */
export const introduceOnce = (env, cwd) => {
	const dir = personDir(env, cwd);
	try {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "night-introduced"), "", { flag: "wx" });
		return INTRO;
	} catch (error) {
		return error?.code === "EEXIST" ? [] : INTRO;
	}
};
