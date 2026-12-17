// regex-position.test.ts: one table for the question "is this `/` a regular expression
// or a division?". skills/_shared/value-position.mjs owns the answer; src/surface-js.ts
// asks it too, and once kept its own copy: the last nine cases are where that copy
// answered the other way. Each case is the code before the `/` and the code from it on.

import { describe, expect, it } from "vitest";
import { expectsValue } from "../skills/_shared/value-position.mjs";
import { lexJs } from "../src/surface-js.ts";

type Case = {
	readonly name: string;
	readonly before: string;
	readonly after: string;
	/** True when the `/` opens a regular expression. */
	readonly regex: boolean;
};

const REGEX = "/x/.test(s)";
const DIVISION = "/ b / c";

const KEYWORDS = [
	"typeof",
	"in",
	"of",
	"yield",
	"await",
	"case",
	"void",
	"delete",
	"instanceof",
	"new",
	"return",
	"throw",
	"do",
	"else",
];

const CASES: readonly Case[] = [
	{ name: "the start", before: "", after: REGEX, regex: true },
	{ name: "after `=`", before: "x = ", after: REGEX, regex: true },
	{ name: "after `(`", before: "f(", after: "/x/)", regex: true },
	{ name: "after `}`", before: "{}\n", after: REGEX, regex: true },
	{ name: "after a spread", before: "[...", after: "/x/g]", regex: true },
	...KEYWORDS.map((kw) => ({
		name: `after \`${kw}\``,
		before: `${kw} `,
		after: REGEX,
		regex: true,
	})),
	{ name: "a / b / c", before: "a ", after: DIVISION, regex: false },
	{ name: "after a call `)`", before: "f(a) ", after: DIVISION, regex: false },
	{ name: "after `)/`", before: "(a)", after: "/x/ 1", regex: false },
	{ name: "after `]`", before: "xs[0]", after: DIVISION, regex: false },
	{ name: "after a string", before: '"s" ', after: DIVISION, regex: false },
	{
		name: "a block comment before the slash, after `return`",
		before: "return /* note */ ",
		after: REGEX,
		regex: true,
	},
	{
		name: "a line comment before the slash, after `return`",
		before: "return // note\n",
		after: REGEX,
		regex: true,
	},
	{
		name: "a block comment before the slash, after an operand",
		before: "a /* note */ ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after a `for (...)` head",
		before: "for (;;) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "after a `with (...)` head",
		before: "with (o) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "after a call inside an `if (...)` condition",
		before: "if (f(a) ",
		after: "/ b / c)",
		regex: false,
	},
	{
		name: "after an optional-chained property named like a keyword",
		before: "x?.return ",
		after: DIVISION,
		regex: false,
	},
	{ name: "after `return!`", before: "return!", after: REGEX, regex: true },
	{ name: "after `if(a)!`", before: "if(a)!", after: REGEX, regex: true },
	{
		name: "after `$` and a keyword",
		before: "a$if ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after a digit and a keyword",
		before: "x1in ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "a comment between `if` and its `(`",
		before: "if /* c */ (ok) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "a long comment between `while` and its `(`",
		before: "while /* a comment longer than the look-back */ (ok) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "after `export default`",
		before: "export default ",
		after: "/re/",
		regex: true,
	},
	{
		name: "after an `if (...)` condition",
		before: "if (ok) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "after a `while (...)` condition",
		before: "while (ok) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "after `a++`",
		before: "a++ ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after `a--`",
		before: "a-- ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after TypeScript's `a!`",
		before: "a! ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after a property named like a keyword",
		before: "x.return ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after a private field named like a keyword",
		before: "this.#in ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "after a non-ASCII name",
		before: "café ",
		after: DIVISION,
		regex: false,
	},
];

/** `code` with each comment blanked to spaces, offsets kept. */
const blankComments = (code: string): string =>
	code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => " ".repeat(c.length));

/** The `(` matching the last `)` in `code`, or 0 without one. */
const lastParenOpen = (code: string): number => {
	let depth = 0;
	for (let i = code.lastIndexOf(")"); i >= 0; i -= 1) {
		if (code[i] === ")") depth += 1;
		else if (code[i] === "(") depth -= 1;
		if (depth === 0) return i;
	}
	return 0;
};

/** The scan state a JS scanner holds at the end of `before` (no strings in it). */
const scanAt = (before: string) => {
	const code = blankComments(before);
	const end = code.trimEnd().length;
	return {
		prev: code[end - 1] ?? "",
		prevEnd: end,
		parenAt: lastParenOpen(code),
	};
};

const ownerSaysRegex = ({ before, after }: Case): boolean =>
	expectsValue(scanAt(before), before + after);

const surfaceJsSaysRegex = ({ before, after }: Case): boolean =>
	lexJs(before + after).bare[before.length] === '"';

describe("regex or division: one table", () => {
	it.each(CASES)("value-position: $name", (c) => {
		expect(ownerSaysRegex(c)).toBe(c.regex);
	});

	it.each(CASES)("surface-js: $name", (c) => {
		expect(surfaceJsSaysRegex(c)).toBe(c.regex);
	});
});

/** Cases whose parentheses only surface-js's own scan can match: a `(` or `)` inside a
    string, template, comment or regex never counts. */
const PAREN_CASES: readonly Case[] = [
	{
		name: "a `)` in a string",
		before: 'if (s === ")") ',
		after: REGEX,
		regex: true,
	},
	{
		name: "a `(` in a string",
		before: 'f("(") ',
		after: DIVISION,
		regex: false,
	},
	{
		name: "a `)` in a template",
		before: "if (s === `)`) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "a `)` in a comment",
		before: "if (ok /* ) */) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "a `)` in a regex",
		before: "if (/\\)/.test(s)) ",
		after: REGEX,
		regex: true,
	},
	{
		name: "a `(` in a regex",
		before: "f(/\\(/) ",
		after: DIVISION,
		regex: false,
	},
	{
		name: "a condition closed before a later call",
		before: "if (ok) f(a) ",
		after: DIVISION,
		regex: false,
	},
];

describe("surface-js: parentheses read from code only", () => {
	it.each(PAREN_CASES)("$name", (c) => {
		expect(surfaceJsSaysRegex(c)).toBe(c.regex);
	});
});
