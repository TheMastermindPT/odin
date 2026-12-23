// facts/js-calls.mjs: what each call ast-grep found on a test or describe name is
// (facts/js-rules.mjs): a test, a describe, a `test.skip(…)` that marks what it stands in,
// or a name with a part Odin does not know; and the title it holds, as written.
//
// Importable (pure): holds, titleOf, readCalls.

import { groupsTests, registersTest } from "../js-test-names.mjs";

const COMMENTS = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
// What follows a callee's first name or call: names joined by dots, and nothing else.
const NAME_PARTS = /^\s*(?:[A-Za-z_$][\w$]*)?(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*$/;
const NAME = /[A-Za-z_$][\w$]*/g;
// The rule only matches a callee that starts with a test or describe name.
const NAME_START = /^[\w$]+/;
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

/** The parts of the name of `call` (`["it", "each"]` for `it.each(…)(…)`), and `made`:
    true when the callee is itself a call. */
const nameOf = (call, { calls, textOf }) => {
	const { start, end } = call.callee;
	const [inner] = calls
		.filter((c) => c !== call && c.start === start && c.end <= end)
		.sort((a, b) => b.end - a.end);
	const from = inner === undefined ? start : inner.end;
	const rest = textOf(from, end).replace(COMMENTS, " ");
	if (inner === undefined) return { parts: partsIn(rest, true), made: false };
	const { parts } = nameOf(inner, { calls, textOf });
	return {
		parts: [...parts, ...partsIn(rest, false)],
		made: rest.trim() === "",
	};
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
export const titleOf = (first, ctx) => {
	if (first === null) return null;
	const filled = withPlainParts(first, ctx);
	const quote = WHOLE_LITERAL.exec(filled)?.[1];
	if (quote === undefined) return null;
	const raw = ctx.textOf(first.start + 1, first.end - 1);
	return { raw, quote, filled: filled.slice(1, -1) };
};

/** True when a `test.skip(…)` call skips what it stands in, and is no test: its first
    argument is no title, and no test body follows it. */
const annotates = ({ parts, title, first, end }, { textOf }) => {
	if (title !== null || !ANNOTATION.test(parts.join("."))) return false;
	return first === null || !A_FUNCTION.test(textOf(first.end, end));
};

/** True for a name that is known to hold no test, or too common to tell. */
const isOther = ({ parts, made }) => {
	const [head, second, third] = parts;
	if (COMMON_WORDS.has(head)) return true;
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

// What a call is, by the first of these that holds; else "unknown": a name with a part
// Odin does not know, on something that reads like a title.
const KINDS = [
	[null, ({ parts, made }) => MAKERS.has(parts.at(-1)) && !made],
	["annotation", annotates],
	["test", isTest],
	["describe", ({ parts }) => groupsTests(parts)],
	[null, ({ title }) => title === null],
	[null, isOther],
	["unknown", () => true],
];
const kindOf = (call, ctx) => KINDS.find(([, is]) => is(call, ctx))[0];

/** Every call of a file that says something of a test, in source order: its place,
    `lines` and `first` argument, `parts`, `title` (`{ raw, quote, filled }` or null) and
    `kind`. `calls` and `holes` are the file's matches, `textOf(start, end)` its text. */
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
