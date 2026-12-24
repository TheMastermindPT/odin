// tests/odin-config-run.test.mjs: the `run` section of `.odin/config.json`
// (skills/_shared/odin-config.mjs): `max_features`, how many features `odin run` moves at
// once (src/run-limit.ts), and `weekly_limit`, how that falls near Claude's weekly usage
// limit (src/run-week.ts).

import { describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";

const WEEKLY = {
	steps: [{ from: 90, max_features: 2 }],
	ignore_if_reset_within_hours: 12,
};
// The fixed example a bad entry's error ends with.
const EXAMPLE =
	' — example: {"max_features":2,"weekly_limit":{"steps":[{"from":90,"max_features":2}],"ignore_if_reset_within_hours":12}}';
const textOf = (config) => JSON.stringify({ version: 1, ...config });
const runOf = (run) => parseOdinConfig(textOf({ run })).run;
const weeklyOf = (weekly_limit) => runOf({ weekly_limit }).weekly_limit;

describe("run.max_features", () => {
	it("is 2 when left out, else a whole number from 1 to 4", () => {
		const defaults = { max_features: 2, weekly_limit: WEEKLY };
		expect(parseOdinConfig(textOf({})).run).toEqual(defaults);
		for (const run of [null, {}]) expect(runOf(run)).toEqual(defaults);
		for (const max_features of [1, 4])
			expect(runOf({ max_features })).toEqual({ ...defaults, max_features });
	});

	it.each([
		...[0, 5, 2.5, "2", null].map((value) => [
			{ max_features: value },
			`run.max_features must be a whole number from 1 to 4, got ${JSON.stringify(value)}`,
		]),
		[[], "run must be an object"],
		[{ max: 2 }, 'run: unknown key "max"'],
	])("%j is an error that says so", (run, problem) => {
		expect(() => runOf(run)).toThrow(problem);
		expect(() => runOf(run)).toThrow(EXAMPLE);
	});
});

describe("run.weekly_limit", () => {
	it("takes a list of steps and the hours before a reset, each at its default when left out", () => {
		expect(weeklyOf({})).toEqual(WEEKLY);
		const steps = [
			{ from: 80, max_features: 3 },
			{ from: 100, max_features: 0 },
		];
		expect(weeklyOf({ steps })).toEqual({ ...WEEKLY, steps });
		expect(weeklyOf({ steps: [] }).steps).toEqual([]);
		for (const hours of [0, 168])
			expect(weeklyOf({ ignore_if_reset_within_hours: hours })).toEqual({
				...WEEKLY,
				ignore_if_reset_within_hours: hours,
			});
	});

	it.each([
		[[], "run.weekly_limit must be an object"],
		[null, "run.weekly_limit must be an object"],
		[{ step: [] }, 'run.weekly_limit: unknown key "step"'],
		[{ steps: {} }, "run.weekly_limit.steps must be a list, got {}"],
		[{ steps: [90] }, "run.weekly_limit.steps[0] must be an object"],
		[
			{ steps: [{ from: 90, max_features: 2 }, { from: 95 }] },
			"run.weekly_limit.steps[1].max_features must be a whole number from 0 to 4, got undefined",
		],
		[
			{ steps: [{ from: 0, max_features: 1 }] },
			"run.weekly_limit.steps[0].from must be a whole number from 1 to 100, got 0",
		],
		[
			{ steps: [{ from: 0.9, max_features: 1 }] },
			"run.weekly_limit.steps[0].from must be a whole number from 1 to 100, got 0.9",
		],
		[
			{ steps: [{ from: 90, max_features: 5 }] },
			"run.weekly_limit.steps[0].max_features must be a whole number from 0 to 4, got 5",
		],
		[
			{ steps: [{ from: 90, max_features: 1, to: 95 }] },
			'run.weekly_limit.steps[0]: unknown key "to"',
		],
		[
			{ ignore_if_reset_within_hours: "12" },
			'run.weekly_limit.ignore_if_reset_within_hours must be a whole number from 0 to 168, got "12"',
		],
	])("%j is an error that says so", (weekly, problem) => {
		expect(() => weeklyOf(weekly)).toThrow(problem);
		expect(() => weeklyOf(weekly)).toThrow(EXAMPLE);
	});
});
