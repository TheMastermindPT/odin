// tests/odin-config-night.test.mjs: `night.offer_from` of .odin/config.json, the hour after
// which Claude may offer the night (hooks/offer-night.mjs), as the parser reads it. The
// other keys are in odin-config.test.mjs.

import { describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";

describe("parseOdinConfig night", () => {
	const withNight = (night) => JSON.stringify({ version: 1, night });

	it("offers nothing when left out, else from a time of the day", () => {
		for (const text of ['{"version":1}', withNight(null), withNight({})])
			expect(parseOdinConfig(text).night).toEqual({ offer_from: null });
		for (const offer_from of ["23:00", "00:00", "7:05"])
			expect(parseOdinConfig(withNight({ offer_from })).night).toEqual({
				offer_from,
			});
	});

	it.each([
		...["24:00", "23", "23:60", "", 23, null].map((value) => [
			withNight({ offer_from: value }),
			`night.offer_from must be a time from 00:00 to 23:59, got ${JSON.stringify(value)}`,
		]),
		[withNight([]), "night must be an object"],
		[withNight({ from: "23:00" }), 'night: unknown key "from"'],
	])("%s is an error that says so", (text, problem) => {
		expect(() => parseOdinConfig(text)).toThrow(problem);
		expect(() => parseOdinConfig(text)).toThrow('{"offer_from":"23:00"}');
	});
});
