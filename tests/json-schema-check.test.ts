// json-schema-check.test.ts — W3 F3b B4 (Q63): src/json-schema-check.ts checks a
// schema-valued `additionalProperties` (the evidence counts map) against every property
// `properties` does not name, instead of passing them unchecked; `false` still refuses
// them and an absent keyword still allows them.

import { describe, expect, it } from "vitest";
import { validate } from "../src/json-schema-check.ts";

describe("json-schema-check: additionalProperties", () => {
	it("Q63: a schema value checks every unnamed property against it", () => {
		const schema = {
			type: "object",
			properties: { total: { type: "integer" } },
			additionalProperties: { type: "integer" },
		};
		expect(validate({ total: 1, a: 2, b: 3 }, schema)).toEqual([]);
		expect(validate({ total: 1, a: "x" }, schema)).toEqual([
			"$.a: expected integer, got string",
		]);
	});

	it("false refuses an unnamed property; no keyword allows it", () => {
		const closed = { type: "object", additionalProperties: false };
		expect(validate({ a: 1 }, closed)).toEqual(["$: unexpected property a"]);
		expect(validate({ a: 1 }, { type: "object" })).toEqual([]);
	});

	it("accepts description as metadata and validates string pattern", () => {
		const schema = {
			type: "string",
			description: "n/a or path:line",
			pattern: "^(n/a|[^:\\r\\n]+:[1-9][0-9]*)$",
		};
		expect(validate("n/a", schema)).toEqual([]);
		expect(validate("src/cart.ts:4", schema)).toEqual([]);
		expect(validate("src/cart.ts", schema)).toEqual([
			`$: does not match ${JSON.stringify(schema.pattern)}`,
		]);
		expect(validate("ok", { type: "string", pattern: 42 })).toEqual([
			"$: pattern must be a string",
		]);
	});
});
