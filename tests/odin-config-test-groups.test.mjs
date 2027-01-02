// tests/odin-config-test-groups.test.mjs: `test_groups` of .odin/config.json, which tests
// depend on which files (`odin suite-proof`, src/test-groups.ts), as the parser reads it.
// The other keys are in odin-config.test.mjs.

import { describe, expect, it } from "vitest";
import {
	OdinConfigError,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";

const GROUP = {
	name: "pay",
	command: ["pnpm", "e2e"],
	paths: ["src/pay/**"],
};
const groupsOf = (test_groups) =>
	parseOdinConfig(JSON.stringify({ version: 1, test_groups })).test_groups;

describe("parseOdinConfig test_groups", () => {
	it("has none when left out or null, and runs from the root when no folder is given", () => {
		expect(groupsOf(undefined)).toEqual([]);
		expect(groupsOf(null)).toEqual([]);
		const inWeb = { ...GROUP, root: "web" };
		expect(groupsOf([GROUP, inWeb])).toEqual([{ ...GROUP, root: "." }, inWeb]);
	});

	it("reads ./src/** as src/**, which is how git names the files", () => {
		const [group] = groupsOf([{ ...GROUP, paths: ["./src/**"] }]);
		expect(group.paths).toEqual(["src/**"]);
	});

	it.each([
		[{ pay: GROUP }, '"test_groups" must be a list'],
		[["pnpm e2e"], "test_groups[0] must be an object — example"],
		[
			[{ ...GROUP, path: [] }],
			'test_groups[0]: unknown key "path"; did you mean "paths"?',
		],
		[[GROUP, { ...GROUP, name: " " }], "test_groups[1].name must be a text"],
		[
			[{ ...GROUP, command: "pnpm e2e" }],
			"test_groups[0].command must be a list of words — example",
		],
		[
			[{ ...GROUP, paths: [] }],
			"test_groups[0].paths must be a non-empty list of globs",
		],
		[
			[{ ...GROUP, paths: ["src/**/*.{ts,tsx}"] }],
			"test_groups[0].paths must be a non-empty list of globs",
		],
		[[{ ...GROUP, root: "../web" }], "test_groups[0].root must be a folder"],
	])("%j is an error", (groups, problem) => {
		expect(() => groupsOf(groups)).toThrow(OdinConfigError);
		expect(() => groupsOf(groups)).toThrow(`.odin/config.json: ${problem}`);
	});
});
