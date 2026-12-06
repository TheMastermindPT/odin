// tests/frontmatter.test.mjs — contract tests for the shared artifact-frontmatter
// parser pair (skills/_shared/frontmatter.mjs). Pins the exact behaviour of the
// definitions moved verbatim out of regen-decisions-index.mjs, so the relocation is
// provably behaviour-preserving (quote-stripping, EOF close, unclosed degrade).

import { describe, expect, it } from "vitest";
import {
	parseFrontmatter,
	parseFrontmatterStrict,
	splitFrontmatter,
} from "../skills/_shared/frontmatter.mjs";

describe("parseFrontmatter / splitFrontmatter", () => {
	it("parses single-line values and strips wrapping quotes", () => {
		expect(parseFrontmatter('---\na: 1\nb: "q"\n---\nbody')).toEqual({
			a: "1",
			b: "q",
		});
	});

	it("splits into fm + body after the closing ---", () => {
		expect(splitFrontmatter('---\na: 1\nb: "q"\n---\nbody')).toEqual({
			fm: { a: "1", b: "q" },
			body: "body",
		});
	});

	it("passes text with no frontmatter through as body", () => {
		expect(splitFrontmatter("no fm")).toEqual({ fm: {}, body: "no fm" });
	});

	it("handles a closing --- at EOF with no trailing newline", () => {
		expect(splitFrontmatter("---\na: 1\n---")).toEqual({
			fm: { a: "1" },
			body: "",
		});
	});

	it("reads a CRLF file's fields like an LF file's, the last field included", () => {
		const crlf = '---\r\na: 1\r\nb: "q"\r\n---\r\nbody\r\n';
		expect(parseFrontmatter(crlf)).toEqual({ a: "1", b: "q" });
		expect(splitFrontmatter(crlf)).toEqual({
			fm: { a: "1", b: "q" },
			body: "body\r\n",
		});
	});

	it("degrades unclosed frontmatter to an empty map", () => {
		expect(parseFrontmatter("---\nunclosed")).toEqual({});
	});
});

// Identity proof for the strict core (shared-vocab-union): parseFrontmatter is rebuilt on
// the same line pattern and quote handling, so these lenient edge cases must not move.
describe("parseFrontmatter keeps its lenient reading", () => {
	it("skips a line that is no field, keeps the last of a repeated key", () => {
		expect(
			parseFrontmatter("---\na: 1\nnot a field\n a: 2\na: 3\n---\n"),
		).toEqual({ a: "3" });
	});

	it("reads a lone quote as empty and keeps an inner quote", () => {
		expect(parseFrontmatter("---\na: \"\nb: it's\nc: 'x'\n---")).toEqual({
			a: "",
			b: "it's",
			c: "x",
		});
	});

	it("ends the block at the first line that starts with ---, four dashes included (G12)", () => {
		expect(parseFrontmatter("---\na: 1\n----\nb: 2\n---")).toEqual({ a: "1" });
	});

	it("keeps the spaces inside a quoted value (G12)", () => {
		expect(parseFrontmatter('---\na: " x "\n---')).toEqual({ a: " x " });
	});

	it("reads text after the opening dashes and a byte order mark as no frontmatter", () => {
		expect(parseFrontmatter("---x\na: 1\n---")).toEqual({ a: "1" });
		expect(parseFrontmatter("﻿---\na: 1\n---")).toEqual({});
	});
});

describe("parseFrontmatterStrict", () => {
	it("reads the same fields as parseFrontmatter, and the body", () => {
		const text = '﻿---\r\nid: a\r\nwhy: "q: r"\r\n\r\n---\r\nbody\r\n';
		expect(parseFrontmatterStrict(text)).toEqual({
			fm: { id: "a", why: "q: r" },
			body: "body\r\n",
		});
	});

	it("reads __proto__ as an ordinary field, so a caller can refuse it (G13)", () => {
		const { fm } = parseFrontmatterStrict("---\n__proto__: x\nid: a\n---\n");
		expect(Object.keys(fm)).toEqual(["__proto__", "id"]);
		expect(Object.hasOwn(fm, "__proto__")).toBe(true);
		expect(Object.getPrototypeOf(fm)).toBeNull();
	});

	it.each([
		[
			"no frontmatter",
			"body",
			/no frontmatter: the file must start with a --- line/,
		],
		["text after the opening dashes", "---x\na: 1\n---\n", /no frontmatter/],
		[
			"no closing line",
			"---\na: 1\n",
			/frontmatter is not closed by a --- line/,
		],
		[
			"a line that is no field, by its file line number (G16)",
			"---\na: 1\nnot a field\n---\n",
			/frontmatter line 3 is not a "key: value" field/,
		],
		[
			"a line that is no field after a blank line and a BOM, by its file line number (G16)",
			"\uFEFF---\r\na: 1\r\n\r\nnot a field\r\n---\r\n",
			/frontmatter line 4 is not a "key: value" field/,
		],
		[
			"a repeated key",
			"---\na: 1\na: 2\n---\n",
			/frontmatter field a appears twice/,
		],
		[
			"a lone quote",
			'---\na: "x\n---\n',
			/frontmatter field a has an unclosed quote/,
		],
		[
			"text after a closing quote (G16)",
			'---\nrule: "eval" is banned\n---\n',
			/frontmatter field rule has text after its closing quote: quote the whole value or none of it/,
		],
	])("refuses %s", (_, text, problem) => {
		expect(() => parseFrontmatterStrict(text)).toThrow(problem);
	});
});
