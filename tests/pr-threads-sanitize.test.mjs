// tests/pr-threads-sanitize.test.mjs: suggestion detection in deep-review's PR
// thread helper (hasSuggestionFence and the bodies parsePrPayload returns), split
// from tests/pr-threads.test.mjs. Bodies are kept whole: a suggestion block stays
// in the text as untrusted reviewer data and only sets hasSuggestion. Pure
// function inputs only; runs fully offline.

import { describe, expect, it } from "vitest";
import {
	hasSuggestionFence,
	parsePrPayload,
} from "../skills/deep-review/_helpers/pr-threads.mjs";

const threadBody = (body) => {
	const { items } = parsePrPayload({
		reviewThreads: [
			{
				id: "PRRT_s",
				isResolved: false,
				isOutdated: false,
				path: "a.ts",
				line: 1,
				comments: [
					{
						id: "PRRC_s",
						author: { login: "coderabbitai[bot]", __typename: "Bot" },
						body,
					},
				],
			},
		],
		reviews: [],
		comments: [],
	});
	return items[0];
};

describe("suggestion blocks stay in the body and set hasSuggestion", () => {
	it.each([
		[
			"a backtick and a tilde fence",
			"Fix:\n```suggestion\nif (x != null) return x;\n```\nAnd:\n~~~SUGGESTION\nreturn fallback;\n~~~\nDone.",
		],
		[
			"a suggestion inside a list item",
			"1. Fix:\n\n    ```suggestion\n    x()\n    ```\n\nAlso, the timeout is never cleared.",
		],
		[
			"a closing fence indented four spaces",
			"Try:\n```suggestion\nconst a = 1;\n    ```\nconst b = true;\n```\nAfter.",
		],
		["tab-indented fences", "- Fix:\n\t```suggestion\n\tx()\n\t```\nAfter."],
		["an unclosed fence", "Try this:\n```suggestion\nconst a = true;\nAfter."],
		[
			"an unclosed fence in a list item",
			"- Fix:\n  ```suggestion\n  x()\n- The timeout is never cleared.",
		],
		[
			"an opener inside indented code",
			"Example:\n\n    ```suggestion\n    x()\n\nThe retry loop never stops.",
		],
		[
			"a CRLF body",
			"Fix:\r\n```suggestion\r\nx()\r\n```\r\nThe timeout is never cleared.",
		],
	])("keeps %s verbatim", (_label, body) => {
		const item = threadBody(body);
		expect(item.body).toBe(body);
		expect(item.comments[0].body).toBe(body);
		expect(item.hasSuggestion).toBe(true);
		expect(item.comments[0].hasSuggestion).toBe(true);
	});

	it.each([
		["```suggestion"],
		["~~~suggestion"],
		["   ```  Suggestion"],
		["````suggestion:-0+1"],
		["see ```suggestion inline"],
	])("detects the opener in %j", (text) => {
		expect(hasSuggestionFence(`Fix:\n${text}\nx()`)).toBe(true);
	});

	it("leaves hasSuggestion false for ordinary fences and plain text", () => {
		const body =
			"Example:\n```ts\nconst a = 1;\n```\nA suggestion: use a loop.";
		expect(hasSuggestionFence(body)).toBe(false);
		expect(threadBody(body)).toMatchObject({ body, hasSuggestion: false });
	});

	it.each([[null], [undefined], [42]])(
		"reads a non-string body %j as empty without a suggestion",
		(body) => {
			expect(hasSuggestionFence(body)).toBe(false);
			expect(threadBody(body)).toMatchObject({
				body: "",
				hasSuggestion: false,
			});
		},
	);
});
