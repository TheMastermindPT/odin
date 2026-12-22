// tests/odin-map-needs.test.mjs — the optional `needs` key of an effort map item: for
// each dependency, what the item needs from it. A slice or task gives a reason for every
// `depends_on` entry, and an epic for every epic it depends on; an epic's own items (its
// slice and task entries) need none. A missing reason is `uncertain` (one diagnostic per
// pair, rule needs-missing), so old maps keep working; a reason for an id that is not a
// dependency, a blank or non-text reason, or `needs` that is not an object is broken.

import { afterEach, describe, expect, it } from "vitest";
import { item, mapCheck, mapOf, putMap } from "./helpers/maps.mjs";
import { initRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-map-needs-");
afterEach(clean);

const repo = () => initRepo(`${temp()}/r`);

/** The check of a map `needs` holding `items`. */
const checkOf = (items) => {
	const dir = repo();
	putMap(dir, "needs", mapOf("needs", items));
	return mapCheck(dir, ["needs"]);
};

const missing = (envelope) =>
	envelope.diagnostics.filter((line) => line.includes("needs-missing"));

describe("odin map check: needs", () => {
	it(
		"a dependency with its reason is acceptable",
		() => {
			const { exitCode, envelope } = checkOf([
				item("a"),
				item("b", { depends_on: ["a"], needs: { a: "the login form" } }),
			]);
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"each dependency with no reason is uncertain, one line per item and dependency",
		() => {
			const { exitCode, envelope } = checkOf([
				item("a"),
				item("b"),
				item("c", { kind: "task", depends_on: ["a", "b"], needs: { a: "x" } }),
				item("d", { depends_on: ["a"] }),
			]);
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.data.maps[0].state).toBe("uncertain");
			const lines = missing(envelope);
			expect(lines).toHaveLength(2);
			expect(lines[0]).toMatch(/docs\/maps\/needs\.md: item c: .*\bb\b/);
			expect(lines[1]).toMatch(/docs\/maps\/needs\.md: item d: .*\ba\b/);
		},
		TIMEOUT,
	);

	it(
		"an epic needs no reason for its own slices and tasks",
		() => {
			const { envelope } = checkOf([
				item("s1"),
				item("t1", { kind: "task" }),
				item("e", { kind: "epic", depends_on: ["s1", "t1"] }),
			]);
			expect(envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"an epic that depends on another epic needs a reason for it",
		() => {
			const without = checkOf([
				item("e1", { kind: "epic" }),
				item("e2", { kind: "epic", depends_on: ["e1"] }),
			]).envelope;
			expect(without.verdict).toBe("uncertain");
			expect(missing(without)).toEqual([
				expect.stringMatching(/item e2: .*\be1\b/),
			]);
			const given = checkOf([
				item("e1", { kind: "epic" }),
				item("e2", {
					kind: "epic",
					depends_on: ["e1"],
					needs: { e1: "the data model" },
				}),
			]).envelope;
			expect(given.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a reason for an id that is not a dependency is broken",
		() => {
			const { exitCode, envelope } = checkOf([
				item("a"),
				item("b", { needs: { a: "the login form" } }),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.diagnostics.join("\n")).toMatch(
				/item b: needs names a, which is not in depends_on/,
			);
		},
		TIMEOUT,
	);

	it.each([
		["a blank reason", { a: "  " }],
		["a reason that is not a text", { a: 3 }],
		["needs that is a list", ["a"]],
		["needs that is null", null],
	])(
		"%s is broken",
		(_what, needs) => {
			const { exitCode, envelope } = checkOf([
				item("a"),
				item("b", { depends_on: ["a"], needs }),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.verdict).toBe("broken");
			expect(envelope.diagnostics.join("\n")).toMatch(/item b: needs/);
		},
		TIMEOUT,
	);
});
