// facts/js-tests.mjs: the tests of one JS/TS file, from what ast-grep found in it
// (facts/js-rules.mjs, each call read by facts/js-calls.mjs), and what they say of a title.
//
//   - A test is a call whose name registers one (js-test-names.mjs, and Playwright's
//     `test.fail`), its lines from that name to the closing parenthesis. A call on a table
//     (`it.each(…)(…)`) is one test, its title as written. On anything Odin does not know
//     (`runner().it(…)`) it is one when a function follows the title.
//   - It is skipped by its own name, by the name of any test or describe around it, and by
//     a `test.skip(…)` or `test.fixme(…)` call standing in it, in a describe around it or in
//     the file: without an argument, and not under an `if`, always; else conditionally.
//     `gated` marks a test only such a condition skips.
//   - A title is a whole string or template literal, as written between its quotes; the
//     `${…}` parts of a template are kept (`filled` is the title with each as `${x}`).
//     Any other first argument is a test whose title is not written out.
//   - `around` is the callee of every describe or test around it, `rows` the text of
//     what its tables name in the file (js-rows.mjs), and `unseen` why neither they nor the
//     test's text show all it runs over (test-tables.mjs). `groups` holds the
//     titles of the describes around it, outermost first (null for one not written out),
//     or is null when it stands in a function that no describe or test takes directly, which
//     anything may call.
//   - `calls` are the calls of a name Odin does not know that may register a test
//     (`dbTest("adds", …)`): reprove-cases.mjs takes them as a doubt, nothing else asks.
//
// What cannot be told is `unsure` with its reason, never a guess: a file ast-grep did not
// finish or found an error in, a call that does not end in `)`, a name with a part Odin
// does not know, a skip in a function that runs when something calls it, and a title no
// test holds in a file where some title is not written out.
//
// Importable (pure): fileFacts, titledTests, answeringTest, jsAnswer.

import { isBuiltin } from "node:module";
import { skipOfName, strongest } from "../js-test-names.mjs";
import { IN_BLOCK, IN_TABLE, isLiteralJsTable } from "../test-tables.mjs";
import { isWrittenTitle } from "../test-titles.mjs";
import { holds, readCalls } from "./js-calls.mjs";
import { rowsReader } from "./js-rows.mjs";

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

/** How a test is skipped, by the names `calls` and the skip calls `marks` around it. */
const skipOf = (calls, marks) => {
	const named = strongest(calls.map(({ parts }) => skipOfName(parts)));
	const skipped = strongest([named, ...marks.map((mark) => mark.skipped)]);
	return {
		skipped,
		...(skipped === "conditional" && !named ? { gated: true } : {}),
	};
};

/** The `loops` that only make one of `tests` each, with no other code in them: the test, the
    `head` of the loop and the `list` it runs over. */
const loopsOf = (loops, tests, codeOf) =>
	loops.flatMap(({ start, end, callee: list }) => {
		const test = tests.find(
			(t) =>
				list.end <= t.from &&
				/^\s*\)\s*\{?\s*$/.test(codeOf(list.end, t.from)) &&
				/^[\s;}]*$/.test(codeOf(t.end, end)),
		);
		return test ? [{ test, head: { start, end: list.end }, list }] : [];
	});

/** What the text of the test and of what is around it (`calls`) does not show: `rows`, the
    text of what its tables name in the file (js-rows.mjs, "" for none), and `unseen`, why
    even that does not show all it runs over, or undefined. A loop that only makes the test
    counts as a table, its head as a part of the text. */
const unseenOf = (calls, test, { tables, loops, blocks, rowsOf, textOf }) => {
	const own = loops.filter((loop) => loop.test === test);
	const heads = own.map(({ head }) => textOf(head.start, head.end));
	const open = calls
		.filter(({ parts }) => /^(?:each|for)$/.test(parts.at(-1)))
		.flatMap(({ maker }) =>
			tables.filter((t) => t.end === maker?.end && t.start >= maker.callee.end),
		)
		.filter((t) => !isLiteralJsTable(textOf(t.start, t.end)))
		.concat(own.map(({ list }) => list));
	const rows = open.length > 0 ? rowsOf(open) : "";
	const isBlock = blocks.has(test.start);
	if (rows === null) return { rows: "", unseen: isBlock ? IN_BLOCK : IN_TABLE };
	return {
		rows: [...heads, rows].join("\n"),
		unseen: isBlock && own.length === 0 ? IN_BLOCK : undefined,
	};
};

const NOT_WRITTEN = { raw: null };

/** One test as the facts keep it, from its own name and everything around it. */
const testOf = (test, { scopes, annotations, ...ctx }) => {
	const outer = scopes.filter((scope) => holds(scope, test));
	const calls = [...outer, test];
	const marks = annotations.filter(
		({ scope }) => scope === undefined || calls.includes(scope),
	);
	const [strange, group] = [[test], outer].map((found) =>
		found
			.filter(({ kind }) => kind === "unknown")
			.map(({ parts }) => `unknown chain ${parts.join(".")}`)
			.at(0),
	);
	const doubt = group ?? marks.find((mark) => mark.unsure)?.unsure;
	const { raw, quote, filled } = test.title ?? NOT_WRITTEN;
	const { textOf, lineOf } = ctx;
	return {
		title: raw,
		quote,
		filled,
		lines: [lineOf(test.from), test.lines[1]],
		text: textOf(test.from, test.end),
		...skipOf(calls, marks),
		around: outer.map((o) => textOf(o.from, o.callee.end)).join("\n"),
		groups: ctx.hidden.has(test.start)
			? null
			: outer.map(({ title }) => title?.raw ?? null),
		...unseenOf(calls, test, ctx),
		...(strange ? { unknown: strange } : {}),
		...(doubt ? { doubt } : {}),
	};
};

/** One string or template literal from end to end, its quote in group 1. */
const LITERAL = /^(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1$/;

const keyOf = ({ start, end }) => `${start}:${end}`;

/** Objects and functions of the runtime or a runner that register no test. */
const BUILT_IN = new Set([
	"Array",
	"JSON",
	"Object",
	"Promise",
	"Reflect",
	"console",
	"expect",
	"jest",
	"process",
	"queueMicrotask",
	"setImmediate",
	"setInterval",
	"setTimeout",
	"vi",
]);
/** A static import with `from`, and a `const` that takes a require: the names and the module. */
const IMPORTS = [
	/\bimport\s+([^;'"]*?)\s+from\s*(['"])([^'"]+)\2/g,
	/\b(?:const|let|var)\s+([^;=]*?)\s*=\s*(?:await\s+import|require)\s*\(\s*(['"])([^'"]+)\2/g,
];
const NAMES = /[A-Za-z_$][\w$]*/g;

/** The names `code` takes from a Node module, but Node's own test runner's. */
const nodeNames = (code) =>
	new Set(
		IMPORTS.flatMap((pattern) => [...code.matchAll(pattern)])
			.filter(([, , , from]) => isBuiltin(from) && !/^node:test\b/.test(from))
			.flatMap(([, names]) => names.match(NAMES) ?? []),
	);

/** The calls of a name Odin does not know that may register a test (js-rules.mjs `other`),
    but the ones it reads as a test (`known`) and those of a Node module or a built-in
    object: `{ title, quote }`, title null when the first argument is no plain literal. */
const callsOf = (others, { known, code, textOf }) => {
	const fromNode = nodeNames(code);
	const isOther = ({ callee }) => {
		const [name] = /^[\w$]*/.exec(textOf(callee.start, callee.end));
		return !BUILT_IN.has(name) && !fromNode.has(name);
	};
	return others
		.filter((call) => !known.has(keyOf(call)))
		.filter(isOther)
		.map(({ first }) => {
			const [, quote, title = null] =
				LITERAL.exec(textOf(first.start, first.end)) ?? [];
			return { title, quote };
		});
};

/** Why a file cannot be told as a whole, or undefined. */
const fileProblem = (hits, size) => {
	const isEnd = ({ rule, start }) => rule === "end" && start >= size;
	if (!hits.some(isEnd)) return "ast-grep did not reach the end";
	const error = hits.find(({ rule }) => rule === "error");
	return error && `ast-grep syntax error at line ${error.lines[0]}`;
};

const startsOf = (hits) => new Set(hits.map(({ start }) => start));

/** `bytes` with each of `comments` turned to spaces, so every place stays put. */
const withoutComments = (bytes, comments) => {
	const code = Buffer.from(bytes);
	for (const { start, end } of comments) code.fill(" ", start, end);
	return code;
};

/** The hits of one file by rule name, in source order. */
const byRule = (hits) => {
	const groups = Object.groupBy(hits, ({ rule }) => rule);
	return (rule) => (groups[rule] ?? []).toSorted((a, b) => a.start - b.start);
};

/** The facts of the file holding `text`, from ast-grep's `hits` in it: `{ status: "ok",
    tests, calls, describes, comments, code }`: each test `{ title (as written, null when not
    written out), quote, filled, lines, text, skipped, gated?, around, rows, unseen, unknown?,
    doubt? }` in source order, `unknown` its own name with a part Odin does not know and
    `doubt` a name around it with one, or a skip it cannot tell; the titles of the describes; the comments' texts; and the text without
    them. Or `{ status: "unsure", why }`. */
export const fileFacts = (text, hits) => {
	const bytes = Buffer.from(text);
	const problem = fileProblem(hits, bytes.length);
	if (problem) return { status: "unsure", why: problem };
	const of = byRule(hits);
	const comments = of("comment").filter(({ end }) => end <= bytes.length);
	const code = withoutComments(bytes, comments);
	const textOf = (start, end) => bytes.toString("utf-8", start, end);
	const codeOf = (start, end) => code.toString("utf-8", start, end);
	const far = [...of("far"), ...of("maker")];
	const known = new Map(far.map((call) => [keyOf(call), call]));
	const calls = [
		...of("call"),
		...[...known.values()].map((call) => ({ ...call, isFar: true })),
	];
	const read = readCalls({ calls, holes: of("hole"), textOf, codeOf });
	const scopes = read.filter(
		({ kind }) => !["annotation", "call"].includes(kind),
	);
	const open = read.filter(({ kind }) => kind === "call").map(keyOf);
	const cut = scopes.find(({ end }) => textOf(end - 1, end) !== ")");
	if (cut)
		return {
			status: "unsure",
			why: `the call at line ${cut.lines[0]} does not end in )`,
		};
	const tests = scopes.filter(({ kind }) => kind !== "describe");
	const loops = loopsOf(of("loop"), tests, codeOf);
	const ctx = {
		scopes,
		loops,
		annotations: annotationsOf(read, scopes, {
			guarded: startsOf(of("guarded")),
			helpers: startsOf(of("helper")),
		}),
		tables: of("table"),
		blocks: startsOf(of("block")),
		hidden: startsOf(of("hidden")),
		rowsOf: rowsReader({ of, loops, textOf, code: codeOf(0, code.length) }),
		textOf,
		lineOf: (at) => textOf(0, at).split("\n").length,
	};
	return {
		status: "ok",
		tests: tests.map((test) => testOf(test, ctx)),
		calls: callsOf(of("other"), {
			known: new Set(calls.map(keyOf)).difference(new Set(open)),
			code: codeOf(0, code.length),
			textOf,
		}),
		describes: scopes
			.filter(({ kind, title }) => kind === "describe" && title !== null)
			.map(({ title }) => title),
		comments: comments.map(({ start, end }) => textOf(start, end)),
		code: codeOf(0, code.length),
	};
};

/** The tests of `file` whose title is `title`, as it reads or as it is written. */
export const titledTests = (file, title) =>
	file.tests.filter(
		({ title: raw, quote }) =>
			raw !== null && isWrittenTitle({ raw, quote }, title),
	);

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

/** The test of `file` that answers for the title `title`: among tests of one title the
    first that is not skipped, else the first; undefined for none. */
export const answeringTest = (file, title) => {
	const same = titledTests(file, title);
	return (
		same.find((test) => test.unknown) ??
		same.find(({ skipped }) => !skipped) ??
		same[0]
	);
};

/** What the facts of one file say of the test `title`, as it reads or as it is written:
    `{ status: "ok", value: { found, lines?, skipped? } }`, or unsure or broken with `why`.
    An unsure answer with a `value` is a title no written test holds. */
export const jsAnswer = (file, title) => {
	if (file.status !== "ok") return { status: file.status, why: file.why };
	const test = answeringTest(file, title);
	if (test === undefined) return absentIn(file.tests);
	const why = test.unknown ?? test.doubt;
	if (why !== undefined) return { status: "unsure", why };
	const { lines, skipped } = test;
	return { status: "ok", value: { found: true, lines, skipped } };
};
