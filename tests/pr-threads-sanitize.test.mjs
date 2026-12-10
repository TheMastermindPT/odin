// tests/pr-threads-sanitize.test.mjs: suggestion-block stripping in deep-review's
// PR thread helper (sanitizeUntrustedBody), split from tests/pr-threads.test.mjs.
// Pure function inputs only; runs fully offline.

import { describe, expect, it } from "vitest";
import { sanitizeUntrustedBody } from "../skills/deep-review/_helpers/pr-threads.mjs";

describe("sanitizeUntrustedBody", () => {
	it("replaces backtick and tilde suggestion fences and sets hasSuggestion", () => {
		const input = [
			"Fix this null check:",
			"```suggestion",
			"if (x != null) return x;",
			"```",
			"And also:",
			"~~~SUGGESTION",
			"return fallback;",
			"~~~",
			"Done.",
		].join("\n");

		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("if (x != null)");
		expect(out.body).not.toContain("return fallback;");
		expect(
			out.body.split(
				"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]",
			),
		).toHaveLength(3);
	});

	it("preserves non-suggestion code fences and sets hasSuggestion: false", () => {
		const input = "Example:\n```ts\nconst a = 1;\n```\n";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	it("does not close a suggestion fence on a line indented four or more spaces", () => {
		const input = [
			"Try:",
			"```suggestion",
			"const a = 1;",
			"    ```",
			"const leaked = true;",
			"```",
			"After.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("leaked");
		expect(out.body).toBe(
			"Try:\n[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]\nAfter.",
		);
	});

	it("keeps a literal suggestion example inside an ordinary longer fence", () => {
		const input = [
			"Use this syntax:",
			"````markdown",
			"```suggestion",
			"return 1;",
			"```",
			"````",
			"Done.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	const OMITTED =
		"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]";

	it("closes a suggestion indented inside a list item and keeps the text after it", () => {
		const input =
			"1. Fix:\n\n    ```suggestion\n    x()\n    ```\n\nAlso, the timeout is never cleared.";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).toBe(
			`1. Fix:\n\n${OMITTED}\n\nAlso, the timeout is never cleared.`,
		);
	});

	it("keeps a suggestion example inside an ordinary fence indented in a list item", () => {
		const input = [
			"1. Syntax:",
			"",
			"    ````markdown",
			"    ```suggestion",
			"    return 1;",
			"    ```",
			"    ````",
			"",
			"Done.",
		].join("\n");
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(false);
		expect(out.body).toBe(input);
	});

	it("still omits a real suggestion dedented out of an indented ordinary fence", () => {
		const out = sanitizeUntrustedBody(
			"1. Note:\n\n   ```\n```suggestion\nevil()\n```\nAfter.",
		);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("evil");
	});

	it("does not close a ~~~suggestion fence with a backtick fence", () => {
		const input = "~~~suggestion\nx()\n```\nstill inside\n~~~\nAfter.";
		const out = sanitizeUntrustedBody(input);
		expect(out.body).toBe(`${OMITTED}\nAfter.`);
	});

	it("reads a leading tab as four columns of indentation", () => {
		const nested = sanitizeUntrustedBody(
			"- Fix:\n\t```suggestion\n\tx()\n\t```\nAfter.",
		);
		expect(nested.body).toBe(`- Fix:\n${OMITTED}\nAfter.`);

		const topLevel = sanitizeUntrustedBody(
			"```suggestion\nx()\n\t```\nleaked\n```\nAfter.",
		);
		expect(topLevel.body).toBe(`${OMITTED}\nAfter.`);
	});

	it("omits unclosed suggestion fences running to EOF", () => {
		const input = "Try this:\n```suggestion\nconst hacked = true;";
		const out = sanitizeUntrustedBody(input);
		expect(out.hasSuggestion).toBe(true);
		expect(out.body).not.toContain("hacked");
		expect(out.body).toContain(
			"[suggestion block omitted: untrusted data; verify at HEAD and fix red-first]",
		);
	});
});
