// facts/js-tests.mjs: the tests of one JS/TS file, from what ast-grep found in it
// (facts/js-rules.mjs, each call read by facts/js-calls.mjs), and what they say of a title.
//
//   - A test is a call whose name registers one (js-test-names.mjs, and Playwright's
//     `test.fail`), its lines from that name to the closing parenthesis. A call on a table
//     (`it.each(…)(…)`) is one test, its title as written.
//   - It is skipped by its own name, by the name of any test or describe around it, and by
//     a `test.skip(…)` or `test.fixme(…)` call standing in it, in a describe around it or in
//     the file: without an argument, and not under an `if`, always; else conditionally.
//   - A title is a whole string or template literal, as written between its quotes; the
//     `${…}` parts of a template are kept (`filled` is the title with each as `${x}`).
//     Any other first argument is a test whose title is not written out.
//
// What cannot be told is `unsure` with its reason, never a guess: a file ast-grep did not
// finish or found an error in, a call that does not end in `)`, a name with a part Odin
// does not know, a call on a module loaded in place (`require("node:test").test(…)`), a skip
// in a function that runs when something calls it, and a title no test holds in a file
// where some title is not written out.
//
// Importable (pure): fileFacts, jsAnswer.

import { skipOfName, strongest } from "../js-test-names.mjs";
import { isWrittenTitle } from "../test-ranges.mjs";
import { holds, readCalls, titleOf } from "./js-calls.mjs";

/** The innermost of `scopes` around `node`, or undefined: the file. */
const scopeOf = (node, scopes) =>
	scopes
		.filter((scope) => holds(scope, node))
		.sort((a, b) => a.start - b.start)
		.at(-1);

/** What each `test.skip(…)` call does to the scope it stands in: `{ scope, skipped }`, or
    `{ scope, unsure }` for one in a named function that is no test's own body. */
const annotationsOf = (read, scopes, { guarded, helpers }) =>
	read
		.filter(({ kind }) => kind === "annotation")
		.map((call) => {
			const scope = scopeOf(call, scopes);
			if (helpers.has(call.start) && scope?.kind !== "test")
				return {
					scope,
					unsure: `a skip in a named function at line ${call.lines[0]} may skip it`,
				};
			const always = call.first === null && !guarded.has(call.start);
			return { scope, skipped: always ? "unconditional" : "conditional" };
		});

const NOT_WRITTEN = { raw: null };

/** One test as the facts keep it, from its own name and everything around it. */
const testOf = (test, scopes, annotations) => {
	const around = scopes.filter((scope) => scope === test || holds(scope, test));
	const marks = annotations.filter(
		({ scope }) => scope === undefined || around.includes(scope),
	);
	const doubts = [
		...around
			.filter(({ kind }) => kind === "unknown")
			.map(({ parts }) => `unknown chain ${parts.join(".")}`),
		...marks.map((mark) => mark.unsure).filter(Boolean),
	];
	const { raw, quote, filled } = test.title ?? NOT_WRITTEN;
	return {
		title: raw,
		quote,
		filled,
		lines: test.lines,
		skipped: strongest([
			...around.map(({ parts }) => skipOfName(parts)),
			...marks.map(({ skipped }) => skipped),
		]),
		...(doubts.length ? { unsure: doubts[0] } : {}),
	};
};

/** The titled call on a module loaded in place as an unsure test, or none: it may be a
    test, and nothing here says what the module is. */
const loadedTest = ({ first, lines }, ctx) => {
	const title = titleOf(first, ctx);
	if (title === null) return [];
	const { raw, quote } = title;
	return [
		{
			title: raw,
			quote,
			filled: raw,
			lines,
			skipped: false,
			unsure: `the call at line ${lines[0]} is on a module loaded in place`,
		},
	];
};

/** Why a file cannot be told as a whole, or undefined. */
const fileProblem = (hits, size) => {
	const isEnd = ({ rule, start }) => rule === "end" && start >= size;
	if (!hits.some(isEnd)) return "ast-grep did not reach the end";
	const error = hits.find(({ rule }) => rule === "error");
	return error && `ast-grep syntax error at line ${error.lines[0]}`;
};

const startsOf = (hits, rule) =>
	new Set(hits.filter((hit) => hit.rule === rule).map(({ start }) => start));

/** The facts of the file holding `text`, from ast-grep's `hits` in it: `{ status: "ok",
    tests }`, each `{ title (as written, null when not written out), quote, filled, lines,
    skipped, unsure? }` in source order, or `{ status: "unsure", why }`. */
export const fileFacts = (text, hits) => {
	const bytes = Buffer.from(text);
	const problem = fileProblem(hits, bytes.length);
	if (problem) return { status: "unsure", why: problem };
	const textOf = (start, end) => bytes.toString("utf-8", start, end);
	const byStart = (a, b) => a.start - b.start;
	const calls = hits.filter(({ rule }) => rule === "call");
	const holes = hits.filter(({ rule }) => rule === "hole").sort(byStart);
	const read = readCalls({ calls, holes, textOf });
	const scopes = read.filter(({ kind }) => kind !== "annotation");
	const cut = scopes.find(({ end }) => textOf(end - 1, end) !== ")");
	if (cut)
		return {
			status: "unsure",
			why: `the call at line ${cut.lines[0]} does not end in )`,
		};
	const annotations = annotationsOf(read, scopes, {
		guarded: startsOf(hits, "guarded"),
		helpers: startsOf(hits, "helper"),
	});
	const loaded = hits.filter(({ rule }) => rule === "loaded").sort(byStart);
	return {
		status: "ok",
		tests: [
			...scopes
				.filter(({ kind }) => kind !== "describe")
				.map((test) => testOf(test, scopes, annotations)),
			...loaded.flatMap((call) => loadedTest(call, { holes, textOf })),
		],
	};
};

/** The answer for a title no written test of `tests` holds. */
const absentIn = (tests) => {
	const value = { found: false };
	const open = tests.find((test) => test.title === null);
	return open === undefined
		? { status: "ok", value }
		: {
				status: "unsure",
				why: `the title of the test at line ${open.lines[0]} is not written out`,
				value,
			};
};

/** What the facts of one file say of the test `title`, as it reads or as it is written:
    `{ status: "ok", value: { found, lines?, skipped? } }`, or unsure or broken with `why`.
    Among tests of one title the first that is not skipped answers, as the scanner's
    (test-ranges.mjs). An unsure answer with a `value` is a title no written test holds. */
export const jsAnswer = (file, title) => {
	if (file.status !== "ok") return { status: file.status, why: file.why };
	const same = file.tests.filter(
		({ title: raw, quote }) =>
			raw !== null && isWrittenTitle({ raw, quote }, title),
	);
	if (same.length === 0) return absentIn(file.tests);
	const unsure = same.find((test) => test.unsure);
	if (unsure) return { status: "unsure", why: unsure.unsure };
	const { lines, skipped } = same.find((test) => !test.skipped) ?? same[0];
	return { status: "ok", value: { found: true, lines, skipped } };
};
