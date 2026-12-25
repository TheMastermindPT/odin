// pytest-stop.mjs: why pytest ended with an exit code that proves nothing (2, 3, 4, an
// unknown one, or an exit 1 with no report), told in the run line of a broken re-proof, and
// so in its summary and its proof record, where the log is not kept. It only words a run
// that is broken already: nothing here makes one red, green or passed.
//
//   - pytest's own line of the log (stopLine), one line, at most LINE_MAX characters, paths
//     inside the scratch copy from its top;
//   - a file that did not load: the first load error, as import-red.mjs judged it;
//   - an exit 4 because a named test is not in the copy that ran: which of the ordinary
//     mistakes it is, read from the file as it ran (its version on the commit when the copy
//     took it from there, else the base's), and what to do about it (missingTest).
//
// Importable: pytestStop, stopLine.

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { plainText } from "./playwright-report.mjs";
import { pythonDefIds } from "./test-titles.mjs";

const LINE_MAX = 200;
// A load error ends with what to do about it (import-red.mjs), which has to fit.
const LOAD_MAX = 400;

/** `text` on one line of at most `max` characters. */
const bounded = (text, max) => {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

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

/** `text` without colours and without the path of the scratch copy, written with `\` or
    `/`. */
const fromScratch = (text, scratch) =>
	[scratch.replaceAll("/", "\\"), scratch.replaceAll("\\", "/")].reduce(
		(left, top) => left.replaceAll(`${top}\\`, "").replaceAll(`${top}/`, ""),
		plainText(text),
	);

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
	return found === undefined ? undefined : bounded(found, LINE_MAX);
};

/** The ids of the log's `ERROR: <what>: <id>` lines, with `/`. */
const idsAfter = (text, scratch, what) =>
	fromScratch(text, scratch)
		.split(/\r?\n/)
		.filter((line) => line.startsWith(`ERROR: ${what}: `))
		.map((line) =>
			line.slice(`ERROR: ${what}: `.length).trim().replaceAll("\\", "/"),
		);

const short = (sha) => sha.slice(0, 12);

/** A test's name without its case id, and the function's alone. */
const nameParts = (name) => {
	const head = name.split("[")[0];
	return { head, fn: head.split("::").at(-1), isCase: head !== name };
};

/** The node ids of the functions called `fn` in the file `path` at `rev`; none when that
    revision has no such file. */
const idsAt = ({ trees }, rev, path, fn) => {
	const files = rev === trees.commit ? trees.commitFiles : trees.baseFiles;
	return files.includes(path)
		? pythonDefIds(trees.textAt(rev, path)).filter(
				(id) => id.split("::").at(-1) === fn,
			)
		: [];
};

/** What to do about a base whose own version of the file ran, when the commit has the
    test. */
const baseRan = ({ trees, from }, path) =>
	from === trees.base
		? `the copy kept the base's version of ${path}, and only ${short(trees.commit)} has the test: see the diagnostic on that file`
		: `the base ${short(trees.base)} lacks it and ${short(trees.commit)} has it, but the slice did not start from that base: give the commit it started from with --base`;

/** Why the test `name` is not in the file `path` that ran. */
const missingTest = (run, { path, name }) => {
	const { trees, plan } = run;
	const { head, fn, isCase } = nameParts(name);
	const ran = idsAt(
		run,
		plan.paths.includes(path) ? trees.commit : trees.base,
		path,
		fn,
	);
	if (ran.includes(head))
		return isCase
			? `${path} has ${head}, but no case ${name.slice(head.length)}: name the whole test, or a case as pytest --collect-only prints it`
			: `${path} has ${head}, but pytest did not collect it there: a condition around it, or pytest's settings, left it out`;
	if (ran.length > 0)
		return `pytest needs the class in the name: ${ran.map((id) => `--test ${path}::${id}`).join(" or ")}`;
	return idsAt(run, trees.commit, path, fn).length > 0
		? baseRan(run, path)
		: `${path} at ${short(trees.commit)} has no ${fn}: check the name, or give the commit that adds the test with --commit`;
};

/** Where the commit has the test of a file that is not there: at the end of a longer path,
    or in a test file the slice changed (a renamed file). */
const otherFiles = (run, { path, name }) => {
	const { commitFiles } = run.trees;
	const { fn } = nameParts(name);
	const deeper = commitFiles.filter((file) => file.endsWith(`/${path}`));
	const files = deeper.length > 0 ? deeper : run.plan.tests;
	return files.flatMap((file) =>
		idsAt(run, run.trees.commit, file, fn).map((id) => `${file}::${id}`),
	);
};

/** Why the file `path` of a named test is not in the copy that ran. */
const missingFile = (run, test) => {
	const { commit, commitFiles } = run.trees;
	if (commitFiles.includes(test.path)) return baseRan(run, test.path);
	const there = otherFiles(run, test);
	return there.length > 0
		? `${short(commit)} has no ${test.path}, but it has ${there.join(" and ")}: name it so`
		: `${short(commit)} has no ${test.path}: write the path from the repository's top folder, or from the folder the command runs in`;
};

/** What an exit 4 on tests or files that are not there says (`call`: pytestStop's), or
    undefined when it is another run or the log names none. */
const notThere = (call, text, trees) => {
	const { code, scratch, runDir, named } = call;
	if (code !== 4) return undefined;
	const lost = idsAfter(text, scratch, "not found");
	const noFile = idsAfter(text, scratch, "file or directory not found");
	if (lost.length + noFile.length === 0) return undefined;
	const run = { ...call, trees: trees() };
	const prefix = relative(scratch, runDir).replace(/\\/g, "/");
	const tests = named.map(({ path, name }) => ({
		path: prefix ? `${prefix}/${path}` : path,
		name,
		given: `${path}::${name}`,
	}));
	const told = [
		...tests
			.filter(({ path, name }) =>
				[name, nameParts(name).head].some((n) =>
					lost.includes(`${path}::${n}`),
				),
			)
			.map((test) => missingTest(run, test)),
		...tests
			.filter(({ given }) => noFile.includes(given))
			.map((test) => missingFile(run, test)),
	];
	const more =
		told.length > 1 ? ` (and ${told.length - 1} more not found)` : "";
	return { why: NO_SUCH_TEST, tell: told.slice(0, 1).map((t) => t + more) };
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
	const tell = [bounded(error, LOAD_MAX)];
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
	const line = stopLine(text, run.scratch);
	const found = notLoaded(run, loadLines) ?? notThere(run, text, trees);
	const said = [line, ...(found?.tell ?? [])].filter(Boolean);
	return {
		why: found?.why,
		detail: said.length > 0 ? `: ${said.join("; ")}` : "",
	};
};
