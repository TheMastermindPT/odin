// tests/text-diff.test.ts: unifiedDiff, one file's exact text before and after as a
// unified diff: one hunk from the first changed line to the last, 3 lines of context,
// line endings kept as written, a missing final newline marked as git marks it.

import { describe, expect, it } from "vitest";
import { unifiedDiff } from "../src/text-diff.ts";

const lines = (n: number, from = 1) =>
	Array.from({ length: n }, (_, i) => `l${i + from}\n`).join("");

describe("unifiedDiff", () => {
	it("equal texts have no diff", () => {
		expect(unifiedDiff("a", "x\n", "x\n")).toBe("");
	});

	it("a change in the middle has 3 lines of context on each side", () => {
		const before = lines(10);
		const after = before.replace("l5\n", "L5\n");
		expect(unifiedDiff("f", before, after)).toBe(
			[
				"--- a/f",
				"+++ b/f",
				"@@ -2,7 +2,7 @@",
				" l2",
				" l3",
				" l4",
				"-l5",
				"+L5",
				" l6",
				" l7",
				" l8",
				"",
			].join("\n"),
		);
	});

	it("a deleted file's text, an emptied file: every line removed", () => {
		expect(unifiedDiff("f", "a\n", "")).toBe(
			"--- a/f\n+++ b/f\n@@ -1,1 +0,0 @@\n-a\n",
		);
	});

	it("keeps a CRLF line ending inside its line", () => {
		expect(unifiedDiff("f", "a\r\n", "a\r\nb\r\n")).toBe(
			"--- a/f\n+++ b/f\n@@ -1,1 +1,2 @@\n a\r\n+b\r\n",
		);
	});
});
