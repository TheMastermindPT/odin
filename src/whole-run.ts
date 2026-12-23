// whole-run.ts: what a re-proof that names no test ran, and which of preflight's calls it
// answers. Such a run takes every test file of one language the slice changed, with one
// runner, so it proves nothing of the other language, nor of tests another runner runs
// (vitest beside Playwright). The proof line keeps both (`whole`, proof-log.ts), and
// `odin next` and `odin accept` ask for the run of each call by them (next-read.ts).
//
// A run counts for a call of the plan when it was in the call's language, and, where
// another call of the plan is not told apart by the language, with the call's runner. A
// line that does not say what it ran (from before it was kept, or of a call that broke
// first) counts only for the one such call on its base: with two, it is owed again.
//
// Importable: WholeRun, wholeRunOf, answers.

import { shellLine } from "../skills/_shared/shell-word.mjs";

/** The language of a run (reprove-language.mjs), null when not told, and its runner: the
    folder it runs from and the command, as one line; null for a call without one. */
export type WholeRun = {
	readonly language: string | null;
	readonly runner: string | null;
};

/** What the words after `odin reprove-red` say of a run with no named test, or null when
    they name one. */
export const wholeRunOf = (words: readonly string[]): WholeRun | null => {
	const end = words.indexOf("--");
	const own = end === -1 ? words : words.slice(0, end);
	if (own.includes("--test")) return null;
	const wordAfter = (flag: string): string | null => {
		const at = own.lastIndexOf(flag);
		return at === -1 ? null : (own[at + 1] ?? null);
	};
	const command = end === -1 ? [] : words.slice(end + 1);
	return {
		language: wordAfter("--language"),
		runner:
			command.length === 0
				? null
				: shellLine([wordAfter("--in") ?? ".", ...command]),
	};
};

/** True when the languages of two calls of the plan do not tell their runs apart: a call
    without one takes the language of the tests it finds. */
const mayShare = (a: WholeRun, b: WholeRun): boolean =>
	a.language === null || b.language === null || a.language === b.language;

/** Whether what a run says it ran (null: it does not say) answers `call`, one of the
    plan's calls with no named test; `others` are the rest of them on the same base. */
export const answers =
	(call: WholeRun, others: readonly WholeRun[]) =>
	(ran: WholeRun | null): boolean => {
		if (ran === null || ran.language === null) return others.length === 0;
		if (call.language !== null && ran.language !== call.language) return false;
		const rivals = others
			.filter((o) => mayShare(o, call) && o.runner !== call.runner)
			.map((o) => o.runner);
		if (rivals.length === 0) return true;
		return call.runner === null
			? !rivals.includes(ran.runner)
			: ran.runner === call.runner;
	};
