// pytest-stop.mjs: why pytest ended with an exit code that proves nothing (2, 3, 4, an
// unknown one, or an exit 1 with no report), told in the run line of a broken re-proof, and
// so in its summary and its proof record. It only words a run that is broken already:
// nothing here makes one red, green or passed.
//
// A log can hold a secret in any shape, cut or escaped, so no line of it is ever copied. The
// text is built from parts whose shape is known: pytest's own fixed wording; ids and paths
// the call or the repository holds (pytest-lost.mjs too); the name of an unknown option,
// never its value; of a file that does not load its path, the exception's class and the
// module an import names, never the message. For anything else it says where to read it.
//
// Importable: pytestStop.

import { readFileSync } from "node:fs";
import { posix, relative } from "node:path";
import { unoverlaidWhy } from "./import-red.mjs";
import { listed, lostCause } from "./pytest-lost.mjs";

const IN_LOG =
	"what pytest said is not kept here: read the log that odin reprove-red names in its output";

const slashed = (text) => text.replaceAll("\\", "/");

/** What `pattern` (global, one group) finds in the log, a path from the copy's top. */
const foundIn = ({ text, scratch }, pattern) => {
	const top = `${slashed(scratch)}/`;
	return [...text.matchAll(pattern)].map(([, found]) =>
		found.trim().replace(top, ""),
	);
};

/** pytest's usage errors that end with a list, and the words of it that may be told. */
const LISTS = [
	["error: unrecognized arguments", /^(?:--[a-z][a-z-]*(?==|$)|-[A-Za-z])/],
	["ERROR: Missing required plugins", /^pytest(?:-[a-z0-9]+)+/],
];

/** What an exit 4 on a list of LISTS says, or undefined. */
const usageError = ({ code, text }) => {
	const told = LISTS.flatMap(([words, known]) => {
		const list = new RegExp(`${words}: (.*)$`, "m").exec(text)?.[1];
		if (list === undefined) return [];
		const names = list.split(/[\s,]+/).flatMap((w) => known.exec(w)?.[0] ?? []);
		return [names.length > 0 ? `${words}: ${listed(names, "and")}` : words];
	});
	return code === 4 ? told[0] : undefined;
};

/** What an exit 4 on tests or files that are not there says, or undefined when it is
    another run or the log names none. */
const notThere = (run) => {
	if (run.code !== 4 || run.named.length === 0) return undefined;
	const lost = foundIn(run, /^ERROR: not found: (.*)$/gm);
	const noFile = foundIn(run, /^ERROR: file or directory not found: (.*)$/gm);
	if (lost.length + noFile.length === 0) return undefined;
	return {
		// src/green-half.ts knows these words.
		why: "no such test in the copy that ran",
		tell: lostCause(run, { lost, noFile }),
	};
};

const UNLOADED =
	/^(?:ERROR: found no collectors for |ImportError while loading conftest '|ERROR )(.*?\.py)\b/gm;

/** The one file of the repository the log says did not load, or undefined. */
const unloadedFile = (run) => {
	const { baseFiles, commitFiles } = run.trees;
	const files = foundIn(run, UNLOADED)
		.flatMap((path) => [path, posix.join(run.prefix, path)])
		.filter((path) => commitFiles.includes(path) || baseFiles.includes(path));
	return new Set(files).size === 1 ? files[0] : undefined;
};

// How import-red.mjs ends the line of an import that is the slice's own red.
const SLICE_ADDS = /\(the slice adds .*\)$/;
const EXCEPTION =
	/^load-error: (?:\w+\.)*(\w{0,60}(?:Error|Exception|Warning|Exit))(?=:|$| \()/;
const MODULE =
	/^load-error: (?:ModuleNotFoundError: No module named|ImportError: cannot import name '\w+' from) '([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)'/;

/** What an exit code says when a test file or a conftest did not load (the first load error
    that is not the slice's own red), or undefined. */
const notLoaded = (run, loadLines) => {
	const line = loadLines.find((error) => !SLICE_ADDS.test(error));
	if (line === undefined) return undefined;
	const file = unloadedFile(run);
	const error = EXCEPTION.exec(line)?.[1] ?? "an error Odin does not name";
	const module = MODULE.exec(line)?.[1];
	const helper = run.plan.notOverlaid
		.map(unoverlaidWhy)
		.find((why) => line.endsWith(`(${why})`));
	return {
		why: run.code === 4 ? "a file did not load" : undefined,
		tell: `${file ? `${file}: ` : ""}${error}${module ? ` on module ${module}` : ""}; ${helper ?? IN_LOG}`,
	};
};

/** Why pytest stopped, for the run line of a run that is broken by its exit code: `{ why?,
    detail }`, `why` in place of the exit code's own words, `detail` what follows them
    (empty when the run said nothing). `call` is reprove-red.mjs's run: its exit `code`,
    `log`, `scratch` copy, `runDir` in it, `named` tests, copy `plan` and the commit the
    slice's changes were read `from`. `loadLines` are its judged load errors, and
    `readTrees()` reads both revisions. */
export const pytestStop = (call, loadLines, readTrees) => {
	const text = slashed(readFileSync(call.log, "utf-8"));
	if (text.trim() === "" && loadLines.length === 0) return { detail: "" };
	const run = {
		...call,
		text,
		trees: readTrees(),
		prefix: slashed(relative(call.scratch, call.runDir)),
	};
	const found = notLoaded(run, loadLines) ?? notThere(run);
	return {
		why: found?.why,
		detail: `: ${found?.tell ?? usageError(run) ?? IN_LOG}`,
	};
};
