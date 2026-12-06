// tests/test-timeout-scale.test.mjs — tests/helpers/timeout.mjs: test time limits stretch
// with ODIN_TEST_TIMEOUT_SCALE, and a bad scale throws instead of quietly being 1.

import { describe, expect, it } from "vitest";
import config from "../vitest.config.mjs";
import { parseScale, scaled, timeoutScale } from "./helpers/timeout.mjs";

describe("vitest.config.mjs defaults", () => {
	// Spawning tests under WSL or on a loaded machine routinely exceed Vitest's 5 s;
	// lowering these back fails tests that rely on the default.
	it("gives every test and hook at least scaled(30_000)", () => {
		expect(config.test.testTimeout).toBeGreaterThanOrEqual(scaled(30_000));
		expect(config.test.hookTimeout).toBeGreaterThanOrEqual(scaled(30_000));
	});
});

describe("parseScale", () => {
	it("is 1 when the variable is unset or empty", () => {
		expect(parseScale(undefined)).toBe(1);
		expect(parseScale("")).toBe(1);
		expect(parseScale("  ")).toBe(1);
	});

	it("reads a positive number, whole or not", () => {
		expect(parseScale("3")).toBe(3);
		expect(parseScale("1.5")).toBe(1.5);
		expect(parseScale("0.5")).toBe(0.5);
	});

	it("throws for a value that is not a positive number, naming it", () => {
		for (const raw of ["0", "-2", "abc", "3x", "Infinity", "NaN"]) {
			expect(() => parseScale(raw)).toThrow(
				`ODIN_TEST_TIMEOUT_SCALE must be a positive number (like 3), got: ${JSON.stringify(raw)}`,
			);
		}
	});
});

describe("scaled", () => {
	it("multiplies by the scale and rounds up to a whole millisecond", () => {
		expect(scaled(2_000, 1)).toBe(2_000);
		expect(scaled(2_000, 3)).toBe(6_000);
		expect(scaled(1_001, 1.5)).toBe(1_502);
	});

	it("uses the variable's scale by default", () => {
		expect(scaled(5_000)).toBe(5_000 * timeoutScale());
	});
});
