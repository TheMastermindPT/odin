// tests/run-pause.test.mjs: how `odin run` reads Claude's usage limit (src/run-pause.ts)
// and the tokens a turn used (src/run-usage.ts). The rules behind every case: only a
// clear limit message counts; a reset time is read in the time zone it names; the run
// waits only for a reset less than 12 h away; usage that is not given is unknown, not 0.

import { describe, expect, it } from "vitest";
import {
	isLimit,
	MAX_AGAIN,
	MAX_WAIT_MS,
	pauseOf,
	RETRY_MS,
	resetOf,
} from "../src/run-pause.ts";
import { amountOf, tokensOf, usageLine } from "../src/run-usage.ts";
import { restOf } from "../src/sleep.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Tuesday 22 December 2026, 14:30 in London, Lisbon and UTC alike (winter time). */
const NOW = Date.UTC(2026, 11, 22, 14, 30);

describe("a clear usage limit message is recognised", () => {
	it.each([
		"You've hit your limit · resets 6pm (Europe/Lisbon)",
		"You’ve hit your weekly limit · resets Dec 23, 11pm",
		"You've hit your limit",
		"You've hit your session limit · resets 6pm",
		"You've hit your usage limit · resets 6pm",
		"5-hour limit reached ∙ resets 6pm",
		"Claude AI usage limit reached|1798000000",
		"Claude usage limit reached. Your limit will reset at 6pm (Europe/Lisbon).",
		// Any other limit that says when it resets, whatever it is called.
		"You've hit your Opus limit · resets 3:45pm",
		"You've hit your Sonnet limit · resets 3:45pm",
		"You've hit your Some Model 7.1 weekly limit · resets Mon 12:00am",
		"You've hit your monthly spend limit · raise it at https://example.com/usage · your session limit resets 3:45pm",
		"You've hit your team's shared budget · ask your admin to raise it · your weekly limit resets Mon 12:00am",
		"spend limit reached · resets Dec 1",
	])("%s", (text) => {
		expect(isLimit(text)).toBe(true);
	});

	it.each([
		"API Error: 500 Internal server error",
		"Not logged in",
		"Prompt is too long",
		"I could not finish: we hit your limit of three retries.",
		"Note: You've hit your limit · resets 6pm (UTC)",
		"You've hit your context limit",
		"You've hit your rate limit · resets 6pm (UTC)",
		// Waiting does not lift these: a person raises the limit, or picks another model.
		"You've hit your monthly spend limit · raise it at https://example.com/usage",
		"You've hit your individual usage limit",
		"You've hit your individual spend limit · ask your admin for a higher limit",
		"Fable limit reached · continuing on Fable 5.1 uses usage credits, and the prompt to confirm went unanswered",
		"API Error: Server is temporarily limiting requests (not your usage limit)",
		"I hit the retry limit; the counter resets 3 times.",
		"You've hit your output token limit · resets 6pm (UTC)",
		"Output token limit reached · resets 6pm (UTC)",
		"Concurrency limit reached · resets 6pm (UTC)",
		"",
	])("an unrelated error is not one: %s", (text) => {
		expect(isLimit(text)).toBe(false);
	});
});

describe("the reset time", () => {
	it("is read in the time zone the message names", () => {
		expect(
			resetOf("You've hit your limit · resets 6pm (Europe/Lisbon)", NOW),
		).toEqual({ at: Date.UTC(2026, 11, 22, 18), zone: "Europe/Lisbon" });
		expect(
			resetOf("You've hit your limit · resets 6:30pm (America/New_York)", NOW),
		).toEqual({ at: Date.UTC(2026, 11, 22, 23, 30), zone: "America/New_York" });
	});

	it("a time more than 12 h ago is tomorrow's, and a date is this year's or the next", () => {
		expect(resetOf("You've hit your limit · resets 1am (UTC)", NOW)?.at).toBe(
			Date.UTC(2026, 11, 23, 1),
		);
		expect(
			resetOf("You've hit your weekly limit · resets Jan 2, 11pm (UTC)", NOW)
				?.at,
		).toBe(Date.UTC(2027, 0, 2, 23));
	});

	it.each([
		["Mon 12:00am (Europe/Lisbon)", Date.UTC(2026, 11, 28), "Europe/Lisbon"],
		["Mon 12:00am (UTC)", Date.UTC(2026, 11, 28), "UTC"],
		["Monday at 9am (Asia/Tokyo)", Date.UTC(2026, 11, 28), "Asia/Tokyo"],
		["Wed 1am (UTC)", Date.UTC(2026, 11, 23, 1), "UTC"],
		// The day is that of the zone: in Tokyo it is Tuesday until 15:00 UTC.
		["Tue 11:45pm (Asia/Tokyo)", Date.UTC(2026, 11, 22, 14, 45), "Asia/Tokyo"],
		["Tue 6pm (UTC)", Date.UTC(2026, 11, 22, 18), "UTC"],
		// Just passed is the past; hours ago is a week from then.
		["Tue 2pm (UTC)", Date.UTC(2026, 11, 22, 14), "UTC"],
		["Tue 9am (UTC)", Date.UTC(2026, 11, 29, 9), "UTC"],
		["Dec 25 at 3pm (UTC)", Date.UTC(2026, 11, 25, 15), "UTC"],
		// The zone may stand without brackets, and a date alone is midnight UTC.
		["on January 1 at 00:00 UTC", Date.UTC(2027, 0, 1), "UTC"],
		["Jan 1", Date.UTC(2027, 0, 1), "UTC"],
	])(
		"a weekday and the other documented forms: resets %s",
		(form, at, zone) => {
			expect(
				resetOf(`You've hit your weekly limit · resets ${form}`, NOW),
			).toEqual({ at, zone });
		},
	);

	it("a weekday across a change of the clock keeps the time on the wall", () => {
		const before = Date.UTC(2026, 2, 25, 12);
		expect(
			resetOf(
				"You've hit your weekly limit · resets Mon 12:00am (Europe/Lisbon)",
				before,
			)?.at,
		).toBe(Date.UTC(2026, 2, 29, 23));
	});

	it("without a zone it is this computer's", () => {
		const read = resetOf(
			"You've hit your weekly limit · resets Mon 12:00am",
			NOW,
		);
		const at = new Date(read?.at ?? Number.NaN);
		expect([at.getDay(), at.getHours(), at.getMinutes()]).toEqual([1, 0, 0]);
		expect(read?.at).toBeGreaterThan(NOW);
		expect((read?.at ?? 0) - NOW).toBeLessThan(8 * 24 * HOUR);
	});

	it("reads a time with more words after it on the same line", () => {
		expect(
			resetOf(
				"You've hit your limit · resets 6pm (Europe/Lisbon). Upgrade at https://example.com/upgrade to keep going.",
				NOW,
			),
		).toEqual({ at: Date.UTC(2026, 11, 22, 18), zone: "Europe/Lisbon" });
		expect(
			resetOf("You've hit your limit · resets 6pm. Upgrade for more.", NOW)?.at,
		).toBeTypeOf("number");
	});

	it("a date just passed is the past, not next year's; one far behind is next year's", () => {
		const newYear = Date.UTC(2027, 0, 1, 12);
		expect(
			resetOf(
				"You've hit your weekly limit · resets Dec 31, 11pm (UTC)",
				newYear,
			)?.at,
		).toBe(Date.UTC(2026, 11, 31, 23));
		expect(
			resetOf("You've hit your weekly limit · resets Jun 1, 1am (UTC)", NOW)
				?.at,
		).toBe(Date.UTC(2027, 5, 1, 1));
		expect(
			resetOf("You've hit your weekly limit · resets Jun 30, 1am (UTC)", NOW)
				?.at,
		).toBe(Date.UTC(2026, 5, 30, 1));
	});

	it("reads the 5-hour limit with minutes, as seen in a trial", () => {
		expect(
			resetOf(
				"You've hit your 5-hour limit · resets 6:10pm (Europe/Lisbon)",
				NOW,
			),
		).toEqual({ at: Date.UTC(2026, 11, 22, 18, 10), zone: "Europe/Lisbon" });
	});

	it("is read from the older form with seconds since 1970", () => {
		expect(resetOf("Claude AI usage limit reached|1798000000", NOW)?.at).toBe(
			1_798_000_000_000,
		);
	});

	it.each([
		"You've hit your limit",
		"You've hit your limit · resets soon",
		"You've hit your limit · resets 6pm (Mars/Olympus)",
		"You've hit your limit · resets 25:00 (UTC)",
		"You've hit your weekly limit · resets Mon 25:00 (UTC)",
		"You've hit your weekly limit · resets Moonday 6pm (UTC)",
		"You've hit your limit · resets 6pm QQQ",
		"You've hit your limit · resets Dec 45",
		// A year, or words that are not understood: never read as if they were not there.
		"You've hit your limit · resets Dec 24, 2026 at 1am (UTC)",
		"You've hit your limit · resets Dec 24 2026",
		"You've hit your limit · resets 3pm Mon (UTC)",
		"You've hit your limit · resets 6pm BST",
		"You've hit your limit · resets 6pm (BST)",
		"You've hit your limit · resets 3 p.m.",
		"You've hit your limit · resets 6pm (UTC) on Friday",
		"You've hit your limit · resets Feb 30",
		"You've hit your limit · resets Feb 30, 6pm (UTC)",
		"You've hit your limit · resets Apr 31 at 6pm (UTC)",
	])("cannot be read from: %s", (text) => {
		expect(resetOf(text, NOW)).toBeNull();
	});
});

describe("what the run does at the limit", () => {
	it("waits until a reset less than 12 h away, and names it", () => {
		const pause = pauseOf(
			"You've hit your limit · resets 6pm (Europe/Lisbon)",
			NOW,
			0,
		);
		expect(pause).toEqual({
			kind: "wait",
			until: Date.UTC(2026, 11, 22, 18) + MIN,
			line: "Claude usage limit reached; going on by itself at 18:00 (Europe/Lisbon), and another feature may start meanwhile. Stop with Ctrl+C.",
		});
	});

	it("tries again every 15 min when the reset time cannot be read", () => {
		expect(pauseOf("You've hit your limit", NOW, 0)).toEqual({
			kind: "wait",
			until: NOW + RETRY_MS,
			line: "Claude usage limit reached; its reset time cannot be read, so it tries again every 15 min, and another feature may start meanwhile. Stop with Ctrl+C.",
		});
	});

	it("goes on a minute later when the reset time has passed already, as with a clock that is off", () => {
		expect(pauseOf("You've hit your limit · resets 2pm (UTC)", NOW, 0)).toEqual(
			{
				kind: "wait",
				until: NOW + MIN,
				line: "Claude usage limit reached; its reset time 14:00 (UTC) has passed already, so it goes on in 1 min, and another feature may start meanwhile. Stop with Ctrl+C.",
			},
		);
	});

	it("a clock time hours behind is tomorrow's: it stops and names that day", () => {
		expect(pauseOf("You've hit your limit · resets 9am (UTC)", NOW, 0)).toEqual(
			{
				kind: "stop",
				why: "Claude usage limit reached; it resets at Dec 23 09:00 (UTC), more than 12 h from now, so odin run stops instead of waiting",
			},
		);
	});

	it("a message seen hours after it was said counts from when it was said", () => {
		const text = "You've hit your limit · resets 6pm (UTC)";
		const later = NOW + 11 * HOUR;
		expect(pauseOf(text, later, 0, NOW)).toMatchObject({
			kind: "wait",
			until: later + MIN,
		});
		const weekly = "You've hit your weekly limit · resets Tue 6pm (UTC)";
		expect(pauseOf(weekly, later, 0, NOW)).toMatchObject({
			kind: "wait",
			until: later + MIN,
		});
	});

	it("a weekly limit with a weekday: waits when it is near, else stops and names the date", () => {
		const weekly = "You've hit your weekly limit · resets Mon 12:00am (UTC)";
		expect(pauseOf(weekly, NOW, 0)).toEqual({
			kind: "stop",
			why: "Claude usage limit reached; it resets at Dec 28 00:00 (UTC), more than 12 h from now, so odin run stops instead of waiting",
		});
		expect(pauseOf(weekly, Date.UTC(2026, 11, 27, 20), 0)).toMatchObject({
			kind: "wait",
			until: Date.UTC(2026, 11, 28) + MIN,
		});
	});

	it("says the words of a reset time that it cannot read", () => {
		expect(
			pauseOf("You've hit your limit · resets soon · see /usage", NOW, 0),
		).toMatchObject({
			kind: "wait",
			until: NOW + RETRY_MS,
			line: expect.stringContaining(
				'its reset time cannot be read ("resets soon"), so it tries again every 15 min',
			),
		});
	});

	it("the 5-hour limit seen in a trial: waits until ten past six", () => {
		expect(
			pauseOf(
				"You've hit your 5-hour limit · resets 6:10pm (Europe/Lisbon)",
				NOW,
				0,
			),
		).toMatchObject({
			kind: "wait",
			until: Date.UTC(2026, 11, 22, 18, 10) + MIN,
			line: "Claude usage limit reached; going on by itself at 18:10 (Europe/Lisbon), and another feature may start meanwhile. Stop with Ctrl+C.",
		});
	});

	it("a weekly limit with a date: the wait counts from the date, across midnight and the year's end", () => {
		const weekly =
			"You've hit your weekly limit · resets Dec 23, 11pm (Europe/Lisbon)";
		expect(pauseOf(weekly, Date.UTC(2026, 11, 23, 12), 0)).toMatchObject({
			kind: "wait",
			until: Date.UTC(2026, 11, 23, 23) + MIN,
		});
		const night = "You've hit your weekly limit · resets Dec 23, 1am (UTC)";
		expect(pauseOf(night, Date.UTC(2026, 11, 22, 23, 30), 0)).toMatchObject({
			kind: "wait",
			until: Date.UTC(2026, 11, 23, 1) + MIN,
		});
		const year =
			"You've hit your weekly limit · resets Jan 1, 2am (Europe/Lisbon)";
		expect(pauseOf(year, Date.UTC(2026, 11, 31, 22), 0)).toMatchObject({
			kind: "wait",
			until: Date.UTC(2027, 0, 1, 2) + MIN,
			line: "Claude usage limit reached; going on by itself at 02:00 (Europe/Lisbon), and another feature may start meanwhile. Stop with Ctrl+C.",
		});
	});

	it("stops with the reset time when it is more than 12 h away", () => {
		expect(MAX_WAIT_MS).toBe(12 * HOUR);
		const pause = pauseOf(
			"You've hit your weekly limit · resets Dec 23, 11pm (Europe/Lisbon)",
			NOW,
			0,
		);
		expect(pause).toEqual({
			kind: "stop",
			why: "Claude usage limit reached; it resets at Dec 23 23:00 (Europe/Lisbon), more than 12 h from now, so odin run stops instead of waiting",
		});
	});

	it("stops when the limit came right after going on three times in a row", () => {
		const text = "You've hit your limit · resets 6pm (Europe/Lisbon)";
		expect(pauseOf(text, NOW, MAX_AGAIN - 1).kind).toBe("wait");
		expect(pauseOf(text, NOW, MAX_AGAIN)).toEqual({
			kind: "stop",
			why: "Claude usage limit reached again right after going on, 3 times in a row; it resets at Dec 22 18:00 (Europe/Lisbon)",
		});
	});

	it("stops trying an unreadable reset time after 12 h", () => {
		const tries = MAX_WAIT_MS / RETRY_MS;
		expect(pauseOf("You've hit your limit", NOW, tries - 1).kind).toBe("wait");
		expect(pauseOf("You've hit your limit", NOW, tries)).toEqual({
			kind: "stop",
			why: "Claude usage limit reached, and it was still there after 12 h of trying every 15 min",
		});
	});
});

describe("the tokens a turn used", () => {
	it("are input, output and cache write, with cache reads apart", () => {
		expect(
			tokensOf({
				input_tokens: 1_200,
				output_tokens: 300,
				cache_read_input_tokens: 1_100_000,
				cache_creation_input_tokens: 180_500,
			}),
		).toEqual({ tokens: 182_000, cached: 1_100_000 });
		expect(tokensOf({ input_tokens: 10, output_tokens: 5 })).toEqual({
			tokens: 15,
			cached: null,
		});
	});

	it.each([
		["no usage", undefined],
		["an empty one", {}],
		["no numbers", { input_tokens: "many" }],
	])("are unknown with %s", (_, usage) => {
		expect(tokensOf(usage)).toBeNull();
	});

	it("are said shortly, with the feature's total", () => {
		expect(amountOf(950)).toBe("950");
		expect(amountOf(182_400)).toBe("182k");
		expect(amountOf(999_700)).toBe("1M");
		expect(amountOf(1_400_000)).toBe("1.4M");
		expect(amountOf(2_000_000)).toBe("2M");
		expect(usageLine({ tokens: 182_000, cached: 1_100_000 }, 1_400_000)).toBe(
			"used 182k tokens this turn (1.1M cached), 1.4M for this feature",
		);
		expect(usageLine({ tokens: 182_000, cached: null }, 182_000)).toBe(
			"used 182k tokens this turn, 182k for this feature",
		);
		expect(usageLine(null, 5_000)).toBe(
			"usage unknown for this turn, 5k for this feature so far",
		);
		expect(usageLine(null, null)).toBe("usage unknown");
	});
});

describe("the sleep that Ctrl+C can end", () => {
	it("tells Ctrl+C apart from a sleep that broke", () => {
		expect(restOf({ status: 0, signal: null })).toBe("rested");
		expect(restOf({ status: null, signal: "SIGINT" })).toBe("interrupted");
		expect(restOf({ status: 0xc000013a, signal: null })).toBe("interrupted");
		expect(restOf({ status: -1073741510, signal: null })).toBe("interrupted");
		expect(restOf({ status: 1, signal: null })).toEqual({ broken: "exit 1" });
		expect(restOf({ status: null, signal: "SIGKILL" })).toEqual({
			broken: "SIGKILL",
		});
		expect(
			restOf({ status: null, signal: null, error: new Error("spawn EPERM") }),
		).toEqual({ broken: "spawn EPERM" });
	});
});
