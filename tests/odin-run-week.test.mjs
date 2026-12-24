// tests/odin-run-week.test.mjs: fewer features near the weekly usage limit
// (`run.weekly_limit`: src/run-week.ts, run-week-file.ts and run.ts). The readings are the
// shapes that Claude Code gave (helpers/fake-claude.mjs); the real `claude` is never
// called, and a long wait of the run only counts, as if it passed.
// The rules behind the cases: a lower number stops no step that is under way; it holds
// until 12 hours before the week resets; what cannot be read is said once, and then
// `run.max_features` alone counts.

import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { runCommand, runFeature } from "../src/run.ts";
import {
	newerWeek,
	placesOf,
	weekInEvent,
	weekInReport,
} from "../src/run-week.ts";
import {
	fakeClaude,
	rateLimitEvent,
	text,
	usageReport,
} from "./helpers/fake-claude.mjs";
import { commit, withRunner, world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-week-");
afterEach(clean);

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-23T12:00:00Z");
const WEEKLY = {
	steps: [{ from: 90, max_features: 2 }],
	ignore_if_reset_within_hours: 12,
};

describe("the week in what Claude Code prints", () => {
	const at = NOW + 72 * HOUR;

	it("an event of a session: the share used of the 7 days, and when they reset", () => {
		expect(weekInEvent(rateLimitEvent(0.57, at), NOW)).toEqual({
			percent: 57,
			resetsAt: at,
		});
	});

	it("an event that says nothing of the week is no reading, and no problem", () => {
		const { rate_limit_info: info } = rateLimitEvent(0.9, at);
		const { five_hour } = info.unifiedWindows;
		for (const event of [
			text("Working."),
			{ type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
			{
				type: "rate_limit_event",
				rate_limit_info: { unifiedWindows: { five_hour } },
			},
			rateLimitEvent(undefined, at),
		])
			expect(weekInEvent(event, NOW)).toBeNull();
	});

	it.each([
		["a share that is a text", rateLimitEvent("90%", at)],
		["a share below 0", rateLimitEvent(-1, at)],
		["a share in percent, a hundred times too high", rateLimitEvent(57, at)],
		["a reset in ms, a thousand times too far", rateLimitEvent(0.9, at * 1000)],
		["no reset", rateLimitEvent(0.9, undefined)],
	])("%s is unreadable, not a number", (_what, event) => {
		expect(weekInEvent(event, NOW)).toBe("unreadable");
	});

	it("a little over the limit is still a share", () => {
		expect(weekInEvent(rateLimitEvent(1.02, at), NOW).percent).toBe(102);
	});

	it("an event that is read again never replaces a newer reading", () => {
		const week = (percent, hours) => ({
			percent,
			resetsAt: at + hours * HOUR,
		});
		const kept = week(93, 0);
		expect(newerWeek(kept, week(50, 0))).toBeNull();
		expect(newerWeek(kept, week(99, -7 * 24))).toBeNull();
		for (const next of [week(94, 0), week(93, 0), week(1, 7 * 24)])
			expect(newerWeek(kept, next)).toEqual(next);
		expect(newerWeek(null, week(1, 0))).toEqual(week(1, 0));
	});

	it("the answer to /usage: the week of all models, not the session or one model", () => {
		expect(weekInReport([text("x"), usageReport(91, at)], NOW)).toEqual({
			percent: 91,
			resetsAt: at,
		});
	});

	it.each([
		[
			"no report",
			[text("Unknown command")],
			"Claude Code gave no usage report",
		],
		[
			"a report without limits",
			[{ type: "assistant", usage_report: { rate_limits: null } }],
			"the usage report names no weekly limit",
		],
		[
			"a week with no reset",
			[
				{
					type: "assistant",
					usage_report: {
						rate_limits: {
							limits: [{ kind: "weekly_all", percent: 95, resets_at: null }],
						},
					},
				},
			],
			"the usage report has a form odin does not know",
		],
	])("%s says why there is no reading", (_what, events, problem) => {
		expect(weekInReport(events, NOW)).toBe(problem);
	});
});

describe("how many features the week allows", () => {
	const most = (percent, hours, { features = 4, weekly = WEEKLY } = {}) =>
		placesOf({ percent, resetsAt: NOW + hours * HOUR }, NOW, {
			max_features: features,
			weekly_limit: weekly,
		}).most;

	it("from 90 percent at most 2, and before that the normal number", () => {
		expect([most(89.9, 72), most(90, 72), most(100, 72)]).toEqual([4, 2, 2]);
		expect(most(95, 72, { features: 1 })).toBe(1);
	});

	it("no cut when the week resets within 12 hours, or has reset", () => {
		expect([most(95, 12.1), most(95, 12), most(95, -1)]).toEqual([2, 4, 4]);
	});

	it("the lowest step that is reached counts, in any order; 0 starts nothing; none never cuts", () => {
		const steps = [
			{ from: 98, max_features: 0 },
			{ from: 80, max_features: 3 },
			{ from: 95, max_features: 1 },
		];
		const weekly = { ...WEEKLY, steps };
		expect([79, 80, 95, 98].map((p) => most(p, 72, { weekly }))).toEqual([
			4, 3, 1, 0,
		]);
		expect(most(100, 72, { weekly: { ...WEEKLY, steps: [] } })).toBe(4);
	});

	it("no reading: the normal number, and the setting that gives it", () => {
		expect(
			placesOf(null, NOW, { max_features: 3, weekly_limit: WEEKLY }),
		).toEqual({ most: 3, why: "run.max_features allows 3", until: null });
	});
});

const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** Feature alpha to build in `dir`, `others` at work in worktrees of their own, and at
    most 3 at once, or what `config` says of `run`. */
const threeFeatures = ({ others = 2, config = { max_features: 3 } } = {}) => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	put(main, ".odin/config.json", JSON.stringify({ version: 1, run: config }));
	const locks = Array.from({ length: others }, (_, n) => {
		const other = `${root}/other${n}`;
		git(main, "worktree", "add", "-q", "-b", `feat/other${n}`, other, "main");
		const lock = join(
			commonDirOf(main),
			"odin",
			"run",
			cycleShardId(other),
			"lock",
		);
		mkdirSync(lock, { recursive: true });
		const owner = {
			pid: process.pid,
			host: hostname(),
			started_at: new Date(),
		};
		writeFileSync(join(lock, "owner.json"), JSON.stringify(owner));
		return lock;
	});
	return { main, dir, locks, claude: fakeClaude(`${root}/bin`) };
};

const build = (w) => {
	commit(
		w.dir,
		"tests/a.test.mjs",
		'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
		"s1 tests",
	);
	return commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
};

/** `odin run` in the worktree; a sleep does the next of `during`, and `wait` stands for
    the long waits that Ctrl+C can end. */
const run = (w, during = [], wait = () => "rested", args = []) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(90_000);
	const outcome = runFeature(args, {
		cwd: w.dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: Date.now,
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			nap();
		},
		wait: (ms) => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			return wait(ms);
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, usage: about(said, "Claude usage") };
};
const about = (said, words) => said.filter((line) => line.includes(words));

/** A session that builds the slice, printing `events` first. */
const builds = (w, ...events) => [
	() => w.claude.called(1),
	() => w.claude.print(text("Working."), ...events),
	() => {
		build(w);
		w.claude.end();
	},
];
const later = () => Date.now() + 72 * HOUR;

describe("a start near the weekly limit", () => {
	it(
		"92% used: the third feature is refused, with the setting, the share and the reset, and nothing starts",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(92, later()));
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^2 features run already: other0, other1; run\.weekly_limit allows 2, since 92% of the week's Claude usage is used \(it resets at \w{3} \d+ \d\d:\d\d \(.+\)\), so nothing was started or sent\. Give the same command again when one of them stops$/,
			);
			expect(w.claude.calls()).toEqual([]);
			const [asked, ...more] = w.claude.usageCalls();
			expect(more).toEqual([]);
			expect(asked.mark).toBe("1");
			expect(asked.args).not.toContain("/usage");
		},
		TIMEOUT,
	);

	it.each([
		["89% used", () => usageReport(89, later())],
		[
			"95% used, but the week resets in 11 hours",
			() => usageReport(95, Date.now() + 11 * HOUR),
		],
	])(
		"%s: the third feature starts",
		(_what, report) => {
			const w = threeFeatures();
			w.claude.usage(report());
			const { exitCode, usage } = run(w, builds(w));
			expect(exitCode).toBe(1);
			expect(w.claude.calls()).toHaveLength(1);
			expect(usage).toEqual([
				"linked: usage        reading the week's Claude usage, which costs nothing and may take a minute",
			]);
		},
		TIMEOUT,
	);

	it.each([0, 1])(
		"max_features 0 starts nothing new beside %i others, and says from when on it does",
		(others) => {
			const w = threeFeatures({
				others,
				config: {
					max_features: 3,
					weekly_limit: { steps: [{ from: 95, max_features: 0 }] },
				},
			});
			w.claude.usage(usageReport(96, later()));
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^nothing new may start now: run\.weekly_limit allows 0, since 96% .*, so nothing was started or sent\. Give the same command again from \w{3} \d+ \d\d:\d\d \(.+\) on$/,
			);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a setting that can change nothing never asks Claude Code",
		() => {
			const w = threeFeatures({ others: 0, config: { max_features: 2 } });
			w.claude.usage(usageReport(99, later()));
			expect(run(w, builds(w)).usage).toEqual([]);
			expect(w.claude.usageCalls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a reading that cannot be had is said once and changes nothing; the next start within the hour does not ask again",
		() => {
			const w = threeFeatures();
			const first = run(w, builds(w));
			expect(first.exitCode).toBe(1);
			expect(first.usage).toEqual([
				"linked: usage        reading the week's Claude usage, which costs nothing and may take a minute",
				"linked: usage        the week's Claude usage cannot be read (Claude Code gave no usage report), so only run.max_features counts",
			]);
			expect(run(w).usage).toEqual([]);
			expect(w.claude.usageCalls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("the week fills up while features run", () => {
	it(
		"the step under way ends, then the run waits before the next one until another stops",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			let naps = 0;
			const { exitCode, said } = run(
				w,
				builds(w, rateLimitEvent(0.93, later())),
				() => {
					naps += 1;
					if (naps === 3) rmSync(w.locks[0], { recursive: true, force: true });
					return "rested";
				},
			);
			expect(exitCode).toBe(1);
			expect(naps).toBe(3);
			const ended = said.findIndex((line) => line.includes("finished"));
			const waits = said.findIndex((line) => line.includes("weekly_limit"));
			const goes = said.findIndex((line) =>
				line.includes("goes on after the wait"),
			);
			expect(said[waits]).toMatch(
				/2 features run already and run\.weekly_limit allows 2, since 93% of the week's Claude usage is used \(it resets at .+\); its last step is done, and the next one starts when there is a place\. Stop with Ctrl\+C\.$/,
			);
			expect(about(said, "weekly_limit")).toHaveLength(1);
			expect(ended).toBeGreaterThan(-1);
			expect(waits).toBeGreaterThan(ended);
			expect(goes).toBeGreaterThan(waits);
			expect(w.claude.calls()).toHaveLength(1);
			// The gates of the built slice ran after the wait.
			expect(said.slice(goes).join("\n")).toContain("preflight");
			expect(said.slice(0, goes).join("\n")).not.toContain("preflight");
			expect(w.claude.usageCalls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a step that the usage limit cut off goes on after the reset, and only then the run waits",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			let naps = 0;
			const { said } = run(
				w,
				[
					() => w.claude.called(1),
					() => w.claude.print(text("Working."), rateLimitEvent(0.93, later())),
					() => w.claude.limit("You've hit your 5-hour limit"),
					() => w.claude.called(2),
					() => {
						build(w);
						w.claude.end();
					},
				],
				() => {
					naps += 1;
					return naps > 20 || w.claude.calls().length > 1
						? "interrupted"
						: "rested";
				},
			);
			expect(w.claude.calls()).toHaveLength(2);
			expect(about(said, "weekly_limit")).toHaveLength(1);
			const at = (words) => said.findIndex((line) => line.includes(words));
			expect(at("weekly_limit")).toBeGreaterThan(at("finished"));
		},
		TIMEOUT,
	);

	it(
		"max_features 0 between two steps: the line says when the next one starts",
		() => {
			const w = threeFeatures({
				others: 0,
				config: {
					max_features: 3,
					weekly_limit: { steps: [{ from: 95, max_features: 0 }] },
				},
			});
			w.claude.usage(usageReport(50, later()));
			const { said } = run(
				w,
				builds(w, rateLimitEvent(0.96, later())),
				() => "interrupted",
			);
			expect(about(said, "weekly_limit")).toEqual([
				expect.stringMatching(
					/implement {4}run\.weekly_limit allows 0, since 96% .*; its last step is done, and the next one starts at \w{3} \d+ \d\d:\d\d \(.+\)\. Stop with Ctrl\+C\.$/,
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"an answer reaches its session, though the week allows fewer by now",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			const question = {
				question: "Which games?",
				header: "Games",
				multiSelect: false,
				options: [{ label: "Recent" }, { label: "Old" }],
			};
			run(w, [
				() => w.claude.called(1),
				() => w.claude.print(rateLimitEvent(0.93, later())),
				() =>
					w.claude.end(
						`ODIN-QUESTION ${JSON.stringify({ questions: [question] })}`,
					),
			]);
			const { envelope } = run(
				w,
				[
					() => w.claude.called(2),
					() => {
						build(w);
						w.claude.end();
					},
				],
				() => "interrupted",
				["--answer=Recent"],
			);
			expect(w.claude.calls()).toHaveLength(2);
			expect(envelope.data.state).toBe("weekly-limit");
		},
		TIMEOUT,
	);

	it(
		"with a place free the run does not wait",
		() => {
			const w = threeFeatures({ others: 1 });
			w.claude.usage(usageReport(50, later()));
			const { exitCode, said } = run(
				w,
				builds(w, rateLimitEvent(0.99, later())),
				() => {
					throw new Error("it waited");
				},
			);
			expect(exitCode).toBe(1);
			expect(about(said, "weekly_limit")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"Ctrl+C while it waits ends the run with a stop line",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			const { exitCode, envelope } = run(
				w,
				builds(w, rateLimitEvent(0.93, later())),
				() => "interrupted",
			);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({
				stopped: "interrupted",
				state: "weekly-limit",
			});
			expect(envelope.summary).toBe(
				"stopped with Ctrl+C while waiting for a place; run odin run again to go on",
			);

			// The next run holds a place from its start: its log no longer says that it waits.
			rmSync(w.locks[0], { recursive: true, force: true });
			expect(run(w).exitCode).toBe(1);
			const folder = join(commonDirOf(w.main), "odin", "run");
			const log = join(folder, cycleShardId(w.dir), "steps.jsonl");
			const lines = readFileSync(log, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			const gate = lines.findIndex(({ event }) => event === "command");
			expect(gate).toBeGreaterThan(0);
			expect(lines[gate - 1].event).toBe("paused");
			expect(Date.parse(lines[gate - 1].until)).toBeLessThan(Date.now());
		},
		TIMEOUT,
	);

	it(
		"an event in an unknown form is said once, and the run goes on as before",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			const odd = rateLimitEvent("93%", later());
			const { exitCode, usage } = run(w, builds(w, odd, odd));
			expect(exitCode).toBe(1);
			expect(usage.slice(1)).toEqual([
				expect.stringContaining(
					"the week's Claude usage cannot be read (an event has a form odin does not know); the last reading counts on",
				),
			]);
		},
		TIMEOUT,
	);

	it(
		"a reading that another run left is used: nobody asks again",
		() => {
			const w = threeFeatures();
			w.claude.usage(usageReport(50, later()));
			run(w, builds(w, rateLimitEvent(0.93, later())), () => "interrupted");
			const file = join(commonDirOf(w.main), "odin", "run-week.json");
			expect(existsSync(file)).toBe(true);
			expect(JSON.parse(readFileSync(file, "utf-8")).week.percent).toBe(93);
			const { envelope, said } = run(w, [], () => "interrupted");
			expect(envelope.data.state).toBe("weekly-limit");
			expect(said.join("\n")).toContain("since 93% of the week's");
			expect(w.claude.usageCalls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
