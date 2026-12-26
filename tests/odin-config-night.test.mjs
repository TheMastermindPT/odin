// tests/odin-config-night.test.mjs: `night` of .odin/config.json, the hour after which
// Claude may offer the night (hooks/offer-night.mjs) and how many trials it builds
// (src/run-trial.ts), as the parser reads it. The
// other keys are in odin-config.test.mjs.

import { describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";

describe("parseOdinConfig night", () => {
	const withNight = (night) => JSON.stringify({ version: 1, night });

	it("offers nothing when left out, else from a time of the day", () => {
		for (const text of ['{"version":1}', withNight(null), withNight({})])
			expect(parseOdinConfig(text).night).toEqual({
				offer_from: null,
				max_trials: 3,
				stop_at_week_percent: null,
				command_minutes: 120,
			});
		for (const offer_from of ["23:00", "00:00", "7:05"])
			expect(parseOdinConfig(withNight({ offer_from })).night).toMatchObject({
				offer_from,
			});
	});

	it("builds up to three trials when left out, else from none to nine", () => {
		for (const max_trials of [0, 1, 9])
			expect(parseOdinConfig(withNight({ max_trials })).night).toMatchObject({
				max_trials,
			});
	});

	it("stops at a share of the week only when that is set, from 1 to 100", () => {
		for (const stop_at_week_percent of [1, 80, 100])
			expect(
				parseOdinConfig(withNight({ stop_at_week_percent })).night,
			).toMatchObject({ stop_at_week_percent });
	});

	it("lets a command run for a number of minutes, from 1 to 720", () => {
		for (const command_minutes of [1, 300, 720])
			expect(
				parseOdinConfig(withNight({ command_minutes })).night,
			).toMatchObject({ command_minutes });
	});

	it.each([
		...[0, 721, "60", null].map((value) => [
			withNight({ command_minutes: value }),
			`night.command_minutes must be a whole number from 1 to 720, got ${JSON.stringify(value)}`,
		]),
		...["24:00", "23", "23:60", "", 23, null].map((value) => [
			withNight({ offer_from: value }),
			`night.offer_from must be a time from 00:00 to 23:59, got ${JSON.stringify(value)}`,
		]),
		...[-1, 10, 1.5, "3", null].map((value) => [
			withNight({ max_trials: value }),
			`night.max_trials must be a whole number from 0 to 9, got ${JSON.stringify(value)}`,
		]),
		...[0, 101, 0.8, null].map((value) => [
			withNight({ stop_at_week_percent: value }),
			`night.stop_at_week_percent must be a whole number from 1 to 100, got ${JSON.stringify(value)}`,
		]),
		[withNight([]), "night must be an object"],
		[withNight({ from: "23:00" }), 'night: unknown key "from"'],
	])("%s is an error that says so", (text, problem) => {
		expect(() => parseOdinConfig(text)).toThrow(problem);
		expect(() => parseOdinConfig(text)).toThrow(
			'{"offer_from":"23:00","max_trials":3}',
		);
	});
});
