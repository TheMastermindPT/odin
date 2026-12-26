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
import { RunLog } from "../src/run-log.ts";
import { nightPlan } from "../src/run-night.ts";
import { outageOf, outageWait } from "../src/run-outage.ts";
import { NightShift } from "../src/run-shift.ts";
import { watchTurn } from "../src/run-watch.ts";
import { readRepo } from "../src/status-git.ts";
import { result, synthetic, text } from "./helpers/fake-claude.mjs";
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
const shiftOf = (w) => {
	const repo = readRepo(w.dir);
	return new NightShift({
		...{ repo, log: new RunLog(repo), named: [], isDry: false },
		...{ now: Date.now, say: () => {} },
	});
};

/** The nth call says its result, and something it started goes on. */
const leavesOne = (w, n) => [
	atCall(w, n, () => w.claude.print(text("Tests run."), result("Done."))),
	(_, said) => {
		// The run has read what was printed before the half hour goes by.
		const seen = said.filter((line) => line.includes("Tests run."));
		return seen.length >= n;
	},
];

/** Moves the clock on until what was left running is ended, and no further: the next session
    has a minute to start. A longer step at once is a computer that slept. */
const untilEnded = (skip, said) => {
	if (said.some((line) => line.includes("ended what it left"))) return true;
	skip(4 * MIN);
	return false;
};

describe("something that a session started runs on after its turn", () => {
	it(
		"is ended at night after half an hour, and the session is told what hung",
		() => {
			const w = world();
			const stop = run(w, ["--max-steps", "2"], {
				during: [...leavesOne(w, 1), untilEnded, ...turn(w, 2)],
			});
			const [first, second] = w.claude.calls();
			expect(second).toMatchObject({ turn: "--resume", id: first.id });
			expect(second.prompt).toContain("still ran long after your turn");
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
					...Array(60).fill((skip) => skip(4 * MIN)),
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
		["API Error: 500 Internal server error", "words"],
		["API Error: 529 Overloaded", "words"],
		["API Error: Connection error.", "words"],
		["API Error: Request timed out.", "words"],
		["getaddrinfo ENOTFOUND api.example.com", "words"],
		["fetch failed", "words"],
		["API Error: 400 invalid request", null],
		["API Error: 401 Invalid authentication", null],
		["Prompt is too long", null],
		["", null],
	])(
		"with no word of its kind, by what Claude Code says: %s: %s",
		(words, is) => {
			expect(outageOf({ status: null, kind: null, words })).toBe(is);
			expect(outageOf({ status: null, kind: "unknown", words })).toBe(is);
		},
	);

	it.each([
		[{ status: 529, kind: null }, "known"],
		[{ status: 408, kind: "unknown" }, "known"],
		[{ status: null, kind: "server_error" }, "known"],
		[{ status: null, kind: "overloaded" }, "known"],
		// Its own word goes before the words.
		[{ status: 400, kind: "server_error" }, null],
		[{ status: null, kind: "authentication_failed" }, null],
		[{ status: null, kind: "invalid_request" }, null],
	])("by its status or kind, whatever it says: %j: %s", (fields, is) => {
		expect(outageOf({ ...fields, words: "connection error" })).toBe(is);
		expect(outageOf({ ...fields, words: "" })).toBe(is);
	});

	/** What the end of a turn that printed `lines`, and `errors` on stderr, is taken for. */
	const outageIn = (lines, errors = "") => {
		const base = join(temp(), "turn.1");
		const end = { type: "odin_exit", status: 1 };
		const all = [...lines, end].map((line) => `${JSON.stringify(line)}\n`);
		writeFileSync(`${base}.jsonl`, all.join(""));
		const host = { base: () => base, errors: () => errors };
		const none = () => {};
		try {
			watchTurn({
				...{ host, turn: { id: "t", turn: 1 }, since: Date.now(), goOn: "" },
				...{ say: none, onStarted: none, onEvent: none, onOver: none },
				...{ hungAfter: () => 1, sleep: none, now: Date.now },
			});
		} catch (error) {
			return error.outage;
		}
		throw new Error("it ended well");
	};
	const broke = (words, fields) => result(words, { is_error: true, ...fields });

	it.each([
		["of the model", (words) => [text(words), broke(words)], null],
		["of Claude Code", (words) => [text("I look."), broke(words)], "words"],
		[
			"of Claude Code, marked as such",
			(words) => [synthetic(words, "unknown"), broke(words)],
			"words",
		],
		[
			"beside a kind that says otherwise",
			(words) => [synthetic(words, "invalid_request"), broke(words)],
			null,
		],
		[
			"beside a status",
			(words) => [text(words), broke(words, { api_error_status: 503 })],
			"known",
		],
	])(
		"words like ECONNREFUSED, %s, are taken for what they are",
		(_, linesOf, is) => {
			expect(outageIn(linesOf("connect ECONNREFUSED 127.0.0.1:5432"))).toBe(is);
		},
	);

	it("what is on stderr counts only without a result: a hook prints there too", () => {
		expect(outageIn([text("I look.")], "fetch failed")).toBe("words");
		const lines = [text("I look."), broke("Prompt is too long")];
		expect(outageIn(lines, "fetch failed")).toBe(null);
	});

	it("is waited out longer each time, up to half an hour", () => {
		expect([1, 2, 3, 9].map((n) => outageWait(n) / MIN)).toEqual([
			10, 20, 30, 30,
		]);
	});

	it("is tried for as long as the night lasts, and costs no try of the step", () => {
		const step = { label: "alpha s1", state: "build-owed", key: "k" };
		/** Whether each of six such ends is followed by another try; another session of the
		    repository ends well before each when `isFine`. */
		const tries = (outage, isFine = false) => {
			const w = world();
			const shift = shiftOf(w);
			const other = new RunLog(readRepo(w.other));
			return Array.from({ length: 6 }, () => {
				shift.started({ ...step, supposed: [] });
				if (isFine)
					other.add({ event: "ended", id: "x", turn: 1, outcome: "finished" });
				const wait = shift.brokeOff(outage);
				return wait !== null && shift.hasStarts(step);
			});
		};
		const always = Array(6).fill(true);
		expect(tries("known")).toEqual(always);
		expect(tries("known", true)).toEqual(always);
		expect(tries("words")).toEqual(always);
		expect(tries(null)[5]).toBe(false);
		// Others reach Claude meanwhile, so these words are about something else.
		expect(tries("words", true)[5]).toBe(false);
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
