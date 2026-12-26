// tests/odin-run-hung.test.mjs: what a night does with work that hangs, with an outage and
// near a limit of the week (src/run-watch.ts, run-outage.ts, run-night.ts). The rules behind
// every case: what a session started and left running holds the night up for half an hour at
// most, and only that is ended; a connection that is gone is tried until the night ends,
// any other failure four times; and over the share of the week that the developer set
// nothing new starts. The real `claude` is never called.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isPidAlive } from "../src/process-alive.ts";
import { nightPlan } from "../src/run-night.ts";
import { isOutage, outageWait } from "../src/run-outage.ts";
import { NightShift } from "../src/run-shift.ts";
import { readRepo } from "../src/status-git.ts";
import { result, text } from "./helpers/fake-claude.mjs";
import { INTENT, S1 } from "./helpers/next-fixtures.mjs";
import {
	atCall,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { commonDirOf, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const MIN = 60_000;
const { temp, clean } = temps("odin-run-hung-");
afterEach(clean);

const world = ({ night = true } = {}) => {
	const w = twoWorktrees(temp());
	if (night) nightOn(w.main);
	return w;
};

/** What decides for the night in `w`, without a run. */
const shiftOf = (w) =>
	new NightShift({
		...{ repo: readRepo(w.dir), log: null, named: [], isDry: false },
		...{ now: Date.now, say: () => {} },
	});

/** The nth call says its result, and something it started goes on. */
const leavesOne = (w, n) => [
	atCall(w, n, () => w.claude.print(text("Tests run."), result("Done."))),
	(skip, said) => {
		// The run has read what was printed before the half hour goes by.
		const seen = said.filter((line) => line.includes("Tests run."));
		return seen.length < n ? false : skip(31 * MIN);
	},
];

describe("something that a session started runs on after its turn", () => {
	it(
		"is ended at night after half an hour, and the session is told what hung",
		() => {
			const w = world();
			const stop = run(w, ["--max-steps", "2"], {
				during: [...leavesOne(w, 1), ...turn(w, 2)],
			});
			const [first, second] = w.claude.calls();
			expect(second).toMatchObject({ turn: "--resume", id: first.id });
			expect(second.prompt).toContain("still ran 30 minutes after your turn");
			expect(isPidAlive(first.pid)).toBe(false);
			expect(stop.said.join("\n")).toContain("ended what it left running");
		},
		TIMEOUT,
	);

	it("is told to one session twice, and then its turn counts as over", () => {
		const shift = shiftOf(world());
		const told = [1, 2, 3].map(() => shift.hungText("a", "pnpm test"));
		expect(told).toEqual([
			expect.stringContaining("pnpm test"),
			expect.stringContaining("pnpm test"),
			null,
		]);
		expect(shift.hungText("b", "pnpm test")).toContain("pnpm test");
		expect(shift.hungText("c", null)).toBe(null);
	});

	it(
		"by day is waited for, however long",
		() => {
			const w = world({ night: false });
			run(w, ["--max-steps", "1"], {
				during: [
					...leavesOne(w, 1),
					(skip) => skip(300 * MIN),
					() => expect(isPidAlive(w.claude.calls()[0].pid)).toBe(true),
					() => w.claude.stop({ status: 0 }),
				],
			});
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("an outage", () => {
	it.each([
		["API Error: 500 Internal server error", true],
		["API Error: 529 Overloaded", true],
		["API Error: Connection error.", true],
		["API Error: Request timed out.", true],
		["getaddrinfo ENOTFOUND api.example.com", true],
		["fetch failed", true],
		["API Error: 400 invalid request", false],
		["API Error: 401 Invalid authentication", false],
		["Prompt is too long", false],
		["it was cut off, exit 1", false],
	])("%s: %s", (said, expected) => {
		const outcome = `the session stopped before its step was done: ${said}, exit 1`;
		expect(isOutage(outcome)).toBe(expected);
	});

	it("is waited out longer each time, up to half an hour", () => {
		expect([1, 2, 3, 9].map((n) => outageWait(n) / MIN)).toEqual([
			10, 20, 30, 30,
		]);
	});

	it("is tried for as long as the night lasts, and costs no try of the step", () => {
		const step = { label: "alpha s1", state: "build-owed", key: "k" };
		const tries = (said) => {
			const shift = shiftOf(world());
			return Array.from({ length: 6 }, () => {
				shift.started({ ...step, supposed: [] });
				const wait = shift.brokeOff(said);
				return wait !== null && shift.hasStarts(step);
			});
		};
		expect(tries("API Error: Connection error.")).toEqual(Array(6).fill(true));
		expect(tries("API Error: 400 bad request")[5]).toBe(false);
	});

	it(
		"is tried by the run after the wait, until the night is off",
		() => {
			const w = world();
			const ERROR = result("API Error: Connection error.", { is_error: true });
			const fails = (n) =>
				atCall(w, n, () => {
					if (n === 2) nightOff(w.main);
					w.claude.stop({ lines: [text("I look."), ERROR] });
				});
			const stop = run(w, [], {
				during: [fails(1), fails(2)],
				wait: () => "rested",
			});
			expect(w.claude.calls()).toHaveLength(2);
			expect(stop.exitCode).toBe(2);
			expect(stop.said.join("\n")).toContain("tries again in 10 min");
		},
		TIMEOUT,
	);
});

describe("a person's step that a session settles at night", () => {
	const plan = (fields) => ({
		kind: "person",
		feature: "alpha",
		label: "alpha",
		slice_file: null,
		evidence: [],
		decision: "",
		...fields,
	});
	const REVIEW = ".odin/artifacts/reviews/r.md";
	it.each([
		[
			"a blocked review after its fix round",
			{
				state: "review-cap",
				decision: "the developer decides: one more fix round, pause",
				evidence: [`${REVIEW}: merge_status blocked`],
			},
			(home) => `/odin:implement ${home}/${REVIEW}`,
			/one more fix round/,
		],
		[
			"fixes that no review read",
			{
				state: "review-cap",
				decision:
					"the developer decides: /odin:deep-review once more, or go on",
			},
			() => "/odin:deep-review",
			/no review read/,
		],
		[
			"a failed validation",
			{
				state: "validation-failed",
				decision: "the developer settles the failed validation v.md",
			},
			(home) => `/odin:implement ${home}/${INTENT}`,
			/v\.md/,
		],
		[
			"a red suite after a merge",
			{ state: "suite-failed", decision: "repair the merge" },
			(home) => `/odin:implement ${home}/${INTENT}`,
			/repair the merge/,
		],
	])("%s", (_, fields, next, told) => {
		const home = ignoredOdinRepo(temp());
		put(home, INTENT, "x");
		const move = nightPlan(home, plan(fields));
		expect(move).toMatchObject({ kind: "agent", next: next(home) });
		expect(move.told).toMatch(told);
	});

	it.each(["accept-owed", "approve", "pr-confirm"])("never %s", (state) => {
		const home = ignoredOdinRepo(temp());
		const asked = plan({ state, slice_file: S1 });
		expect(nightPlan(home, asked)).toBe(asked);
	});
});

describe("night.stop_at_week_percent", () => {
	const at = (w, percent, limit) => {
		const night = { stop_at_week_percent: limit };
		put(w.main, ".odin/config.json", JSON.stringify({ version: 1, night }));
		const now = Date.now();
		const week = { percent, resetsAt: now + 72 * 60 * MIN };
		const folder = join(commonDirOf(w.main), "odin");
		mkdirSync(folder, { recursive: true });
		const kept = { schema: 1, week, read_at: now, asked_at: now };
		writeFileSync(join(folder, "run-week.json"), JSON.stringify(kept));
	};

	it(
		"reached, nothing new starts, and the run says why",
		() => {
			const w = world();
			at(w, 80, 80);
			const stop = run(w);
			expect(w.claude.calls()).toEqual([]);
			expect(stop.data.stopped).toBe("week");
			expect(stop.told).toMatch(/80% of the week's Claude usage/);
		},
		TIMEOUT,
	);

	it.each([
		["below it", { percent: 79 }],
		["by day", { percent: 99, night: false }],
	])(
		"%s, work starts as ever",
		(_, { percent, night }) => {
			const w = world({ night });
			at(w, percent, 80);
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
