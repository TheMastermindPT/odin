// tests/title-pattern.test.mjs — a test title as written, matched to the names a run
// reports: `it.each` placeholders and the `${…}` of a title made in a loop (odin#101).

import { describe, expect, it } from "vitest";
import { bucketOf } from "../skills/_shared/reprove-junit.mjs";
import { titlePattern } from "../skills/_shared/title-pattern.mjs";

const isRunOf = (title, name, options) =>
	new RegExp(`^${titlePattern(title, options)}$`).test(name);

describe("titlePattern", () => {
	it.each([
		["B1: a ${kind} is refused", "B1: a big one is refused", true],
		["B1: a ${kind} is refused", "B1: a big one is accepted", false],
		["B1: ${n} file${n > 1 ? 's' : ''}", "B1: 1 file", true],
		["B1: ${pick({ a: { b } })} ends", "B1: x ends", true],
		["B1: ${pick({ a: { b } })} ends", "B1: x })} ends", true],
		["B1: ${pick({ a: { b } })} ends", "B1: x stops", false],
		["B1: ${open", "B1: ${open", true],
		["B1: ${open", "B1: anything", false],
		["B1: ${kind} (%s) 100%%", "B1: a (b) 100%", true],
		["B1: $user.name in", "B1: Ann in", true],
		["B1: %s in", "B1:  in", false],
		["B1: costs $5 (a+b)", "B1: costs $5 (a+b)", true],
	])("%j against %j: %s", (title, name, expected) => {
		expect(isRunOf(title, name)).toBe(expected);
	});

	it("reads interpolations side by side as one value", () => {
		expect(titlePattern("B1: ${a}${b}${c} x")).toBe("B1: .* x");
		expect(titlePattern("%s${a}%s")).toBe(".+.*.+");
	});

	it("keeps a printf word literal for a runner without it.each", () => {
		const options = { each: false };
		expect(isRunOf("%s of ${kind}", "%s of all", options)).toBe(true);
		expect(isRunOf("%s of ${kind}", "some of all", options)).toBe(false);
	});
});

describe("the bucket of a test whose title is made in a loop", () => {
	const path = "tests/a.test.mjs";
	const test = { path, name: "B1: a ${kind} is refused" };
	const ran = (name, failed) => ({ classname: path, name, failed });

	it.each([
		["every case failed", [true, true], "failed"],
		["one case passed", [true, false], "mixed"],
		["every case passed", [false, false], "passed"],
	])("%s: %j is %s", (_title, [first, second], bucket) => {
		const records = [
			ran("group > B1: a big is refused", first),
			ran("group > B1: a small is refused", second),
			ran("group > B2: a big is kept", !first),
		];
		expect(bucketOf(records, test).bucket).toBe(bucket);
	});

	it("is not-found when only other tests ran, and never read across a nesting", () => {
		const records = [
			ran("B2: a big is refused", true),
			ran("B1: a big > small is refused", true),
		];
		expect(bucketOf(records, test).bucket).toBe("not-found");
	});

	it("a file that failed to load stays failed-to-load", () => {
		const records = [ran(path, true)];
		expect(bucketOf(records, { path, name: "${title}" }).bucket).toBe(
			"failed-to-load",
		);
	});
});
