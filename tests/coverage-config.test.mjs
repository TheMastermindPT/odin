// tests/coverage-config.test.mjs — the coverage report counts every folder of plugin
// source the tests exercise. A folder left out of `coverage.include` reads as "not
// measured" rather than "uncovered", so its untested code never shows.

import { matchesGlob } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.mjs";

const { include } = config.test.coverage;
const covered = (file) => include.some((glob) => matchesGlob(file, glob));

describe("coverage include", () => {
	it("measures hooks, src and the shared skill helpers", () => {
		const files = [
			"hooks/enforce-readonly-agent.mjs",
			"hooks/_shared.mjs",
			"src/cli.ts",
			"skills/_shared/cycles.mjs",
			"skills/deep-review/_helpers/review-preflight.mjs",
		];
		expect(files.filter((file) => !covered(file))).toEqual([]);
	});

	it("never measures the tests themselves", () => {
		expect(config.test.coverage.exclude).toContain("tests/**");
	});
});
