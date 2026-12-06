// tests/git-path.test.mjs: one reader for the paths git writes in patch headers
// (skills/_shared/git-path.mjs), shared by src/cross-patch.ts and deep-review's
// net-diff.mjs, so the two never drift apart (L9, R2).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseNumstat } from "../evals/harness/extract-cases.mjs";
import {
	numstatRecords,
	pathChunks,
	unescaped,
	unquoted,
} from "../skills/_shared/git-path.mjs";

const read = (path) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("git-path: a header path read as git wrote it", () => {
	it.each([
		["a plain path", "b/src/a.mjs", "b/src/a.mjs"],
		["a trailing tab", "b/src/my file.mjs\t", "b/src/my file.mjs"],
		["a quoted path with a quote", '"b/src/a\\"b.mjs"', 'b/src/a"b.mjs'],
		["a C escape", '"b/src/a\\tb.mjs"', "b/src/a\tb.mjs"],
		["octal UTF-8 bytes", '"b/src/caf\\303\\251.mjs"', "b/src/café.mjs"],
		["a backslash", '"b/src/a\\\\b.mjs"', "b/src/a\\b.mjs"],
	])("unquoted reads %s", (_, token, path) => {
		expect(unquoted(token)).toBe(path);
	});

	it("unescaped reads every named C escape to its byte", () => {
		expect(unescaped('\\a\\b\\t\\n\\v\\f\\r\\"\\\\')).toBe(
			'\x07\b\t\n\v\f\r"\\',
		);
	});

	it("numstatRecords keeps a path with a tab whole (git -z never quotes it)", () => {
		expect(
			numstatRecords("1\t2\tsrc/a\tb.mjs\0-\t-\timg/logo.png\0\n"),
		).toEqual([
			{ path: "src/a\tb.mjs", added: 1, deleted: 2 },
			{ path: "img/logo.png", added: 0, deleted: 0 },
		]);
	});

	it("extract-cases' parseNumstat keeps a path with a tab whole", () => {
		expect(parseNumstat("3\t0\tsrc/a\tb.mjs\0", "fix x")).toEqual([
			{ path: "src/a\tb.mjs", added: 3, deleted: 0 },
		]);
	});

	it("pathChunks splits 200 paths of 173 bytes by bytes, not only by count (K11)", () => {
		const paths = Array.from(
			{ length: 200 },
			(_, i) => `${"p".repeat(165)}-${String(i).padStart(3, "0")}.txt`,
		);
		expect(Buffer.byteLength(paths[0])).toBe(173);
		const chunks = pathChunks(paths);
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		expect(chunks.flat()).toEqual(paths);
		for (const chunk of chunks)
			expect(
				chunk.reduce((sum, p) => sum + Buffer.byteLength(p) + 1, 0),
			).toBeLessThanOrEqual(24 * 1024);
	});

	it("pathChunks keeps short paths in chunks of at most 200, and a long one alone", () => {
		const short = Array.from({ length: 401 }, (_, i) => `f${i}`);
		expect(pathChunks(short).map((c) => c.length)).toEqual([200, 200, 1]);
		const long = "x".repeat(30 * 1024);
		expect(pathChunks(["a", long, "b"])).toEqual([["a"], [long], ["b"]]);
		expect(pathChunks([])).toEqual([]);
	});

	it("review-range reads pathChunks from the one module, with no copy", () => {
		const text = read("../skills/deep-review/_helpers/review-range.mjs");
		expect(text).toMatch(
			/import \{[^}]*\bpathChunks\b[^}]*\} from "\.\.\/\.\.\/_shared\/git-path\.mjs"/,
		);
		expect(text).not.toMatch(/function pathChunks|LS_TREE_CHUNK/);
	});

	it.each([
		"../src/cross-patch.ts",
		"../skills/deep-review/_helpers/net-diff.mjs",
	])("%s imports the one reader and keeps no copy", (path) => {
		const text = read(path);
		expect(text).toMatch(
			/from "\.\.\/(?:\.\.\/)*(?:skills\/)?_shared\/git-path\.mjs"/,
		);
		expect(text).not.toMatch(/const ESCAPES|const unescaped|const bytesOf/);
	});
});
