// pytest-stop.mjs: why pytest ended with an exit code that proves nothing (2, 3, 4, an
// unknown one, or an exit 1 with no report), told in the run line of a broken re-proof, and
// so in its summary and its proof record, where the log is not kept. It only words a run
// that is broken already: nothing here makes one red, green or passed.
//
//   - pytest's own line of the log (stopLine), at most LINE_MAX characters, paths inside the
//     scratch copy from its top; left out, and said so, when it looks like it holds a secret
//     (shown-line.mjs);
//   - a file that did not load: the first load error, as import-red.mjs judged it, shown by
//     the same rule;
//   - an exit 4 because a named test is not in the copy that ran: what is wrong with the
//     call and what to do about it (pytest-lost.mjs).
//
// Importable: pytestStop, stopLine.

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { lostCause } from "./pytest-lost.mjs";
import { cleanText, shownLine } from "./shown-line.mjs";

const LINE_MAX = 200;
// A load error ends with what to do about it (import-red.mjs), which has to fit.
const LOAD_MAX = 400;
const SECRET = "left out, since it looks like it holds a secret";

/** The words of a run line for an exit 4 on a test or a file that is not there
    (src/green-half.ts knows them). */
const NO_SUCH_TEST = "no such test in the copy that ran";

const USAGE = /^(?:ERROR: )?usage: /m;
const USAGE_ERROR = /^.*: error: \S.*$/m;
// pytest's own lines, the most telling first.
const STOP_LINES = [
	/^ERROR: \S.*$/m,
	/^ImportError while loading conftest .*$/m,
	/^ERROR \S.*$/m,
	/^INTERNALERROR> \w[\w.]*(?:Error|Exception|Exit)\b.*$/m,
];

/** `text` without control characters and without the path of the scratch copy, written with
    `/`, with `\`, or with `\\` as Python's repr does. */
const fromScratch = (text, scratch) => {
	const parts = scratch.split(/[\\/]/);
	return ["\\\\", "\\", "/"].reduce(
		(left, sep) => left.replaceAll(`${parts.join(sep)}${sep}`, ""),
		cleanText(text),
	);
};

/** The line after a `usage:` one that says what was wrong: the first says nothing. */
const usageError = (shown) => {
	const at = shown.search(USAGE);
	return at < 0 ? undefined : USAGE_ERROR.exec(shown.slice(at))?.[0];
};

/** pytest's own line of the log `text` on why it stopped, or undefined. */
export const stopLine = (text, scratch) => {
	const shown = fromScratch(text, scratch);
	const found =
		usageError(shown) ??
		STOP_LINES.map((re) => re.exec(shown)?.[0]).find(Boolean);
	return found === undefined
		? undefined
		: (shownLine(found, LINE_MAX) ?? `pytest's own line is ${SECRET}`);
};

/** The ids of the log's `ERROR: <what>: <id>` lines, with `/`. */
const idsAfter = (shown, what) =>
	shown
		.split(/\r?\n/)
		.filter((line) => line.startsWith(`ERROR: ${what}: `))
		.map((line) =>
			line.slice(`ERROR: ${what}: `.length).trim().replaceAll("\\", "/"),
		);

/** What an exit 4 on tests or files that are not there says, or undefined when it is
    another run or the log names none. */
const notThere = (run, text, trees) => {
	const { code, scratch, runDir } = run;
	if (code !== 4) return undefined;
	const shown = fromScratch(text, scratch);
	const lost = idsAfter(shown, "not found");
	const noFile = idsAfter(shown, "file or directory not found");
	if (lost.length + noFile.length === 0) return undefined;
	const prefix = relative(scratch, runDir).replace(/\\/g, "/");
	const call = { ...run, trees: trees(), prefix };
	return { why: NO_SUCH_TEST, tell: lostCause(call, { lost, noFile }) };
};

const LOAD_ERROR = "load-error: ";

// How import-red.mjs ends the line of an import that is the slice's own red.
const SLICE_ADDS = /\(the slice adds .*\)$/;

/** What an exit code says when a test file or a conftest did not load (the first load error
    that is not the slice's own red), or undefined. */
const notLoaded = ({ code, scratch }, loadLines) => {
	const line = loadLines.find((error) => !SLICE_ADDS.test(error));
	if (line === undefined) return undefined;
	const error = fromScratch(line.slice(LOAD_ERROR.length), scratch);
	const tell = shownLine(error, LOAD_MAX) ?? `its error is ${SECRET}`;
	return code === 4 ? { why: "a file did not load", tell } : { tell };
};

/** Why pytest stopped, for the run line of a run that is broken by its exit code: `{ why?,
    detail }`, `why` in place of the exit code's own words, `detail` what follows them
    (empty when the log tells nothing). `run` is reprove-red.mjs's: its exit `code`, `log`,
    `scratch` copy, `runDir` in it, `named` tests, copy `plan` and the commit the slice's
    changes were read `from`. `loadLines` are its judged load errors, and `trees()` reads
    both revisions. */
export const pytestStop = (run, loadLines, trees) => {
	const text = readFileSync(run.log, "utf-8");
	const found = notLoaded(run, loadLines) ?? notThere(run, text, trees);
	const said = [stopLine(text, run.scratch), found?.tell].filter(Boolean);
	return {
		why: found?.why,
		detail: said.length > 0 ? `: ${said.join("; ")}` : "",
	};
};
