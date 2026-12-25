// facts/js-calls.mjs: what each call ast-grep found on a test or describe name is
// (facts/js-rules.mjs): a test, a describe, a `test.skip(…)` that marks what it stands in,
// or a name with a part Odin does not know; and the title it holds, as written.
//
// A name on anything Odin does not know (`vitest.it(…)`, `(await import(…)).test(…)`,
// `t.test(…)`) is read from that name on, and only as a test or describe with a title and
// a function: the rule `far` found it, whatever stands before the dot.
//
// Importable (pure): holds, readCalls.

import {
	DESCRIBE_HEADS,
	groupsTests,
	registersTest,
	TEST_HEADS,
} from "../js-test-names.mjs";

// What follows a callee's first name or call: names joined by dots, and nothing else.
const NAME_PARTS = /^\s*(?:[A-Za-z_$][\w$]*)?(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*$/;
const NAME = /[A-Za-z_$][\w$]*/g;
// The rule only matches a callee that starts with a test or describe name.
const NAME_START = /^[\w$]+/;
/** The dotted names a callee ends with. */
const LAST_NAMES = /[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*$/;
/** Stands in a name for a part that is no plain name (`it["each"]`), which no vocabulary
    knows. */
const COMPUTED = "[…]";
/** Stands in a title for each `${…}` part: one that every reader of titles gets right. */
const PLAIN_PART = "$" + "{x}";
/** One string or template literal from end to end, its quote in group 1. */
const WHOLE_LITERAL = /^(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1$/;

// Calls on a test name that hold no test and skip none (Vitest and Playwright).
const NO_TEST = new Set([
	"abort",
	"afterAll",
	"afterEach",
	"aroundAll",
	"aroundEach",
	"beforeAll",
	"beforeEach",
	"expect",
	"extend",
	"info",
	"override",
	"scoped",
	"setTimeout",
	"slow",
	"step",
	"use",
]);
// Variables are named like these too (Playwright's `context.route("…")`).
const COMMON_WORDS = new Set(["context", "suite"]);
// `it.each(table)` alone makes a function; the call on it is the test.
const MAKERS = new Set(["each", "for", "skipIf", "runIf"]);
const ANNOTATION = /^(?:it|test)\.(?:skip|fixme)$/;
const A_FUNCTION = /^\s*,\s*(?:async\b|function\b|\(|[A-Za-z_$][\w$]*\s*=>)/;

/** True when `outer` is another node around `inner`. */
export const holds = (outer, inner) =>
	outer !== inner && outer.start <= inner.start && inner.end <= outer.end;

/** The parts of the text `rest` that ends a callee; `first` when it starts it too. */
const partsIn = (rest, first) => {
	if (NAME_PARTS.test(rest)) return rest.match(NAME) ?? [];
	return first ? [NAME_START.exec(rest)[0], COMPUTED] : [COMPUTED];
};

const isHead = (name) => TEST_HEADS.has(name) || DESCRIBE_HEADS.has(name);

/** The parts of a far callee `text` from its first test or describe name on, and where
    that name starts (`at`, in bytes): `vitest.it.skip` is `["it", "skip"]`. Null when the
    names it ends with hold none. */
const farParts = (text) => {
	const last = LAST_NAMES.exec(text);
	const names = [...(last?.[0].matchAll(NAME) ?? [])];
	const head = names.findIndex(([name]) => isHead(name));
	if (head < 0) return null;
	return {
		parts: names.slice(head).map(([name]) => name),
		at: Buffer.byteLength(text.slice(0, last.index + names[head].index)),
	};
};

/** The parts of the name of `call` (`["it", "each"]` for `it.each(…)(…)`), `made`: true
    when the callee is itself a call, and `from`: where the name starts. */
const nameOf = (call, { calls, codeOf }) => {
	const { start, end } = call.callee;
	const [inner] = calls
		.filter((c) => c !== call && c.start === start && c.end <= end)
		.sort((a, b) => b.end - a.end);
	const rest = codeOf(inner === undefined ? start : inner.end, end);
	if (inner !== undefined) {
		const { parts, from } = nameOf(inner, { calls, codeOf });
		return {
			parts: [...parts, ...partsIn(rest, false)],
			made: rest.trim() === "",
			from,
			maker: inner,
		};
	}
	if (!call.isFar)
		return { parts: partsIn(rest, true), made: false, from: start };
	const far = farParts(rest);
	return { parts: far?.parts ?? [], made: false, from: start + (far?.at ?? 0) };
};

/** The text of `first` with each of its `${…}` parts, among the file's `holes`, plain. */
const withPlainParts = (first, { holes, textOf }) => {
	let text = "";
	let at = first.start;
	for (const hole of holes.filter((h) => holds(first, h))) {
		text += textOf(at, hole.start) + PLAIN_PART;
		at = hole.end;
	}
	return text + textOf(at, first.end);
};

/** The title a first argument is: `{ raw, quote, filled }`, or null when it is no whole
    string or template literal. */
const titleOf = (first, ctx) => {
	if (first === null) return null;
	const filled = withPlainParts(first, ctx);
	const quote = WHOLE_LITERAL.exec(filled)?.[1];
	if (quote === undefined) return null;
	const raw = ctx.textOf(first.start + 1, first.end - 1);
	return { raw, quote, filled: filled.slice(1, -1) };
};

/** True when a `test.skip(…)` call skips what it stands in, and is no test: its first
    argument is no title, and no test body follows it. */
const annotates = ({ parts, title, first, end }, { codeOf }) => {
	if (title !== null || !ANNOTATION.test(parts.join("."))) return false;
	return first === null || !A_FUNCTION.test(codeOf(first.end, end));
};

/** True for a call with one argument that is no title (`test(value)`): with no body it is
    no test whose title is computed. */
const isAlone = ({ title, first, end }, { codeOf }) =>
	title === null &&
	(first === null || !/^\s*,\s*[^\s)]/.test(codeOf(first.end, end)));

/** True for a name that is known to hold no test, or too common to tell. */
const isOther = ({ parts, made, isFar }) => {
	const [head, second, third] = parts;
	if (isFar || COMMON_WORDS.has(head)) return true;
	return NO_TEST.has(second)
		? !made
		: second === "describe" && third === "configure";
};

/** True for a call that registers a test. Playwright's `test.fail` does with a title;
    without one it marks the test around it. */
const isTest = ({ parts, title }) =>
	registersTest(parts) ||
	(title !== null &&
		parts[1] === "fail" &&
		registersTest([parts[0], ...parts.slice(2)]));

/** True for a call Odin says nothing of that may still register a test: a part it does not
    know on a title that cannot be read (`it.custom(title, run)`), or on a common word
    (`suite.add("adds", run)`). Only js-tests.mjs `calls` keeps it. */
const mayRegister = ({ parts, title, isFar }) => {
	const [head, second, third] = parts;
	if (isFar || NO_TEST.has(second)) return false;
	if (second === "describe" && third === "configure") return false;
	return title === null || COMMON_WORDS.has(head);
};

// What a call is, by the first of these that holds; else "unknown": a name with a part
// Odin does not know, on something that reads like a title.
const KINDS = [
	[null, ({ parts, made }) => MAKERS.has(parts.at(-1)) && !made],
	[null, ({ isFar, title }) => isFar && title === null],
	["annotation", annotates],
	[null, isAlone],
	["test", isTest],
	["describe", ({ parts }) => groupsTests(parts)],
	["call", mayRegister],
	[null, ({ title }) => title === null],
	[null, isOther],
	["unknown", () => true],
];
const kindOf = (call, ctx) => KINDS.find(([, is]) => is(call, ctx))[0];

/** Every call of a file that says something of a test, in source order: its place,
    `lines` and `first` argument, `parts` and where its name starts (`from`), the call that
    made its callee (`maker`, for `it.each(…)(…)`), `title` (`{ raw, quote, filled }` or
    null) and `kind` (`call`: one that is none of these and may register a test). `calls` and `holes` are the file's matches, `textOf(start, end)` its
    text and `codeOf` the same with comments blanked. */
export const readCalls = (ctx) => {
	const { calls } = ctx;
	const isCallee = (call) =>
		calls.some(
			(c) => c !== call && c.start === call.start && c.callee.end >= call.end,
		);
	return calls
		.filter((call) => !isCallee(call))
		.map((call) => ({
			...call,
			...nameOf(call, ctx),
			title: titleOf(call.first, ctx),
		}))
		.map((call) => ({ ...call, kind: kindOf(call, ctx) }))
		.filter(({ kind }) => kind !== null)
		.sort((a, b) => a.start - b.start);
};
