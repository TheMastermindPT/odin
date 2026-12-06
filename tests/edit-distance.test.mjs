// tests/edit-distance.test.mjs: skills/_shared/edit-distance.mjs, the one owner of
// edit distance: Levenshtein, except that a case-only difference counts as 1, and the
// single nearest known word within a bound (an equal-distance tie names none).

import { describe, expect, it } from "vitest";
import {
	editDistance,
	nearestWithin,
} from "../skills/_shared/edit-distance.mjs";

describe("editDistance", () => {
	it.each([
		["", "", 0],
		["abc", "abc", 0],
		["", "abc", 3],
		["abc", "", 3],
		["runner", "runners", 1],
		["roots", "root", 1],
		["drivr", "driver", 1],
		["paht", "path", 2],
		["kitten", "sitting", 3],
		["seamfit", "seam_fit", 1],
	])("%j to %j is %i", (a, b, distance) => {
		expect(editDistance(a, b)).toBe(distance);
		expect(editDistance(b, a)).toBe(distance);
	});

	it.each([
		["RUNNERS", "runners"],
		["Version", "version"],
		["Rule_ID", "rule_id"],
	])("a case-only difference (%j, %j) is 1, never 0", (a, b) => {
		expect(editDistance(a, b)).toBe(1);
		expect(editDistance(b, a)).toBe(1);
	});

	it("matching is case-sensitive otherwise: a case change plus an edit counts both", () => {
		expect(editDistance("Runner", "runners")).toBe(2);
	});
});

describe("nearestWithin", () => {
	const KNOWN = ["cat", "car", "dog"];
	const BOUND = { maxDistance: 2, maxLength: 64 };

	it("names the single nearest word within the bound", () => {
		expect(nearestWithin("dot", KNOWN, BOUND)).toBe("dog");
		expect(nearestWithin("dg", KNOWN, BOUND)).toBe("dog");
	});

	it("the nearest wins over a farther word within the bound", () => {
		expect(nearestWithin("cart", ["cart_s", "car"], BOUND)).toBe("car");
	});

	it("an equal-distance tie names none", () => {
		expect(nearestWithin("cab", KNOWN, BOUND)).toBeUndefined();
	});

	it("nothing within the bound names none", () => {
		expect(nearestWithin("horse", KNOWN, BOUND)).toBeUndefined();
		expect(
			nearestWithin("dot", KNOWN, { ...BOUND, maxDistance: 0 }),
		).toBeUndefined();
	});

	it("an exact match is distance 0 and wins", () => {
		expect(nearestWithin("cat", KNOWN, BOUND)).toBe("cat");
	});

	it("a word longer than maxLength is never compared; one at maxLength is", () => {
		const at = "a".repeat(64);
		expect(nearestWithin(at, [`${at}b`], BOUND)).toBe(`${at}b`);
		const over = "a".repeat(65);
		expect(nearestWithin(over, [`${over}b`], BOUND)).toBeUndefined();
	});
});
