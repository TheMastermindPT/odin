// whole-run.ts: what a re-proof that names no test ran, and which of preflight's calls it
// answers. Such a run takes every test file of one language the slice changed, with one
// runner, so it proves nothing of the other language, nor of tests another runner runs
// (vitest beside Playwright). The proof line keeps both (`whole`, proof-log.ts), and
// `odin next` and `odin accept` ask for the run of each call by them (next-read.ts).
//
// A run counts for a call of the plan when it was in the call's language, from its folder
// and with its runner, by its name (`npx vitest` is Vitest); where another call of the plan
// has the same three, by the whole command. A line that does not say what it ran
// (from before it was kept, or of a call that broke first) counts only for the one such
// call on its base: with two, it is owed again.
//
// Importable: WholeRun, wholeRunOf, answers, isLeftOut.

import { isJs } from "../skills/_shared/runners.mjs";
import { shellLine, shellWords } from "../skills/_shared/shell-word.mjs";

/** The language of a run (reprove-language.mjs), null when not told, and its runner: the
    folder it runs from and the command, as one line; null for a call without one. */
export type WholeRun = {
	readonly language: string | null;
	readonly runner: string | null;
	/** Of a call only: no runner Odin names can run its files (runners.mjs). */
	readonly isForeign?: boolean;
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

/** A runner the plan can name (runners.mjs), as a word of a command: `vitest`,
    `node_modules/vitest/vitest.mjs`, `node_modules/@playwright/test/cli.js`. */
const NAME = /.*(?:^|[\\/@])(pytest|vitest|playwright|jest)(?=$|[\\/.@])/;

/** The runner `command` starts, by its name, if it is one of those. */
const nameOfCommand = (command: readonly string[]): string | undefined =>
	NAME.exec(command.find((w) => NAME.test(w)) ?? "")?.[1];

/** The same of a runner line, whose first word is the folder. */
const nameIn = (runner: string): string | undefined =>
	nameOfCommand(shellWords(runner).slice(1));

/** True for a test file that the JavaScript runner `command` starts cannot run: a run of
    it leaves the file out, and the file has a call of its own (WholeRun isForeign). */
export const isLeftOut = (
	path: string,
	command: readonly string[],
): boolean => {
	const name = nameOfCommand(command);
	return name !== undefined && name !== "pytest" && !isJs(path);
};

/** The folder of a runner and that name, else the whole line: `npx vitest run` is the
    planned `node node_modules/vitest/vitest.mjs run`. */
const nameOf = (runner: string): string => {
	const [folder = ""] = shellWords(runner);
	const name = nameIn(runner);
	return name === undefined ? runner : shellLine([folder, name]);
};

/** True when the run was not with the call's runner. Without one on either side nothing
    is known (a call that found none is completed by hand), but for files no runner Odin
    names can run: a run with one of those left them out. */
const isOtherRunner = (call: WholeRun, ran: WholeRun): boolean => {
	if (ran.runner === null) return false;
	if (call.runner === null)
		return call.isForeign === true && nameIn(ran.runner) !== undefined;
	return nameOf(call.runner) !== nameOf(ran.runner);
};

/** True when the run was not in the call's language. A call without one is for files that
    are neither Python nor a JavaScript-like test, so a Python run is another's unless it
    was with the call's own runner. */
const isOtherLanguage = (call: WholeRun, ran: WholeRun): boolean =>
	call.language === null
		? ran.language === "python" && call.runner === null
		: ran.language !== call.language;

/** Whether what a run says it ran (null: it does not say) answers `call`, one of the
    plan's calls with no named test; `others` are the rest of them on the same base. */
export const answers =
	(call: WholeRun, others: readonly WholeRun[]) =>
	(ran: WholeRun | null): boolean => {
		if (ran === null || ran.language === null) return others.length === 0;
		if (isOtherLanguage(call, ran) || isOtherRunner(call, ran)) return false;
		const rivals = others.filter((o) => mayShare(o, call));
		// The same runner with two configs is told apart by the whole line.
		return call.runner === null
			? !rivals.some((o) => o.runner !== null && !isOtherRunner(o, ran))
			: ran.runner === call.runner ||
					!rivals.some((o) => o.runner !== null && !isOtherRunner(o, call));
	};
