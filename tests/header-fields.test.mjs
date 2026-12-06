// tests/header-fields.test.mjs: the one-line, date and source checks a tracked header
// shares (skills/_shared/header-fields.mjs): a rule file's metadata.odin (rule-file.ts)
// and a Defect Memory lesson's frontmatter read them from this one module.

import { describe, expect, it } from "vitest";
import { isDate, isLine, isSource } from "../skills/_shared/header-fields.mjs";

describe("header fields", () => {
	it("isLine: one non-empty line with no control character", () => {
		expect(isLine("a b")).toBe(true);
		for (const value of ["", "   ", "a\nb", "a\r\nb", "a\tb", 7, null])
			expect(isLine(value), JSON.stringify(value)).toBe(false);
	});

	it("isLine: the Unicode line and paragraph separators break a line too (G14)", () => {
		for (const value of ["a\u2028b", "a\u2029b"])
			expect(isLine(value), JSON.stringify(value)).toBe(false);
	});

	it("isDate: a real calendar date written YYYY-MM-DD", () => {
		expect(isDate("2024-02-29")).toBe(true);
		for (const value of [
			"2023-02-29",
			"2026-13-01",
			"2026-1-01",
			" 2026-01-01",
			20260101,
		])
			expect(isDate(value), JSON.stringify(value)).toBe(false);
	});

	it("isSource: a commit SHA or a finding fingerprint, in hex", () => {
		for (const value of ["abc1234", "fp:abc1234", "a".repeat(64)])
			expect(isSource(value), value).toBe(true);
		for (const value of [
			"abc123",
			"ABC1234",
			"fp:",
			"a".repeat(65),
			"sha:abc1234",
			7,
		])
			expect(isSource(value), JSON.stringify(value)).toBe(false);
	});
});
