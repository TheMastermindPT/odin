// packet-cites.test.ts — which decision ids a slice's text cites (src/packet-cites.ts):
// each id it names, and every id between the two ends of a range (`D11 to D19`). What
// only looks like a range (a list, an id with a letter, two prefixes) cites its own ids
// and nothing between them.

import { describe, expect, it } from "vitest";
import { citedIds } from "../src/packet-cites.ts";

const IDS = ["D1", "D2", "D3", "D4", "D-1", "D-2", "D-3", "E2", "D2a"];
const cited = (text: string) => IDS.filter(citedIds(text).cites);

describe("citedIds: ranges", () => {
	it.each([
		"D1 to D3",
		"D1 through D3",
		"D1-D3",
		"D1 - D3",
		"D1–D3",
		"D1 – D3",
		"D1..D3",
		"D1...D3",
		"D1-3",
		"D1–3",
		"D1..3",
		"`D1` to `D3`",
		"**D1** to **D3**",
		"**D1 to D3**.",
		"(D1-D3)",
		"D1 to\nD3",
		"D01 to D03",
	])("%j cites D1, D2 and D3", (text) => {
		expect(cited(`Follows ${text}`)).toEqual(["D1", "D2", "D3"]);
	});

	it.each(["D-1 to D-3", "D-1-D-3", "D-1-3"])(
		"%j cites D-1, D-2 and D-3, never D1 to D3",
		(text) => {
			expect(cited(text)).toEqual(["D-1", "D-2", "D-3"]);
		},
	);

	it("a range and single ids add up", () => {
		expect(cited("D1 to D2, and D4, E2")).toEqual(["D1", "D2", "D4", "E2"]);
	});
});

describe("citedIds: not a range", () => {
	it.each([
		["a list", "- D1\n- D3", ["D1", "D3"]],
		["a comma list", "D1, D3", ["D1", "D3"]],
		["two prefixes", "D1 to E2", ["D1", "E2"]],
		["an id with a hyphen before its number", "D-1 and D-3", ["D-1", "D-3"]],
		["a start with a letter", "D1a to D3", ["D3"]],
		["an end with a letter", "D1 to D3a", ["D1"]],
		["a rejected option's id as the end", "D1 to D3.R1", ["D1", "D3"]],
		["a short form with spaces", "D1 - 3 items", ["D1"]],
		["a bare number after `to`", "D1 to 3", ["D1"]],
		["a longer number run", "D1-3-4", ["D1"]],
		["part of a word", "XD1 to D3", ["D3"]],
	])("%s", (_, text, want) => {
		expect(cited(text)).toEqual(want);
	});

	it.each([
		["descending", "D3 to D1", ["D1", "D3"]],
		["over 100 ids", "D1 to D900", ["D1"]],
		["in short form, descending", "D3-1", ["D1", "D3"]],
	])("a range %s is reported, not expanded", (_, text, want) => {
		expect(cited(text)).toEqual(want);
		expect(citedIds(text).skipped).toEqual([text]);
	});

	it("both ends of a range not expanded are cited, in short form too", () => {
		for (const text of ["D1-900", "D1 to D900", "D900..1", "D900\u2013D1"]) {
			const { cites } = citedIds(text);
			expect([text, cites("D1"), cites("D900"), cites("D2")]).toEqual([
				text,
				true,
				true,
				false,
			]);
		}
		const hyphened = citedIds("D-3-1").cites;
		expect([hyphened("D-1"), hyphened("D1")]).toEqual([true, false]);
	});

	it("a range read normally reports nothing", () => {
		expect(citedIds("D1 to D100").skipped).toEqual([]);
	});
});
