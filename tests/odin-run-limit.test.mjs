// tests/odin-run-limit.test.mjs: `odin run` at Claude's usage limit, and the tokens it
// says a turn used (src/run.ts, run-pause.ts, run-usage.ts, run-watch.ts). A fake `claude`
// plays the session (helpers/fake-claude.mjs); the real one is never called. A long wait
// of the run is only counted, as if it passed: the run sleeps, it never spins.
// The rules behind every case: only a clear limit message makes the run wait; it waits
// on its own and goes on with the same session; it never waits more than 12 h, nor
// forever; and usage that Claude did not give is unknown, never 0.

import { spawn } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { CONTINUE } from "../src/run-pause.ts";
import { fakeClaude, result, text } from "./helpers/fake-claude.mjs";
import { commit, S1, withRunner, world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-limit-");
afterEach(clean);

const MIN = 60_000;
const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** Feature alpha, slice s1 to build in a linked worktree, and the fake host. */
const toBuild = () => {
	const root = temp();
	const w = world(root, { build: false });
	git(w.dir, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(w.dir, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(w.dir);
	cpSync(`${w.dir}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { ...w, main: w.dir, dir, claude: fakeClaude(`${root}/bin`) };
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

const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** The longest sleep of the run that the test lets pass in real time. */
const SHORT_MS = 2_000;

/** Thrown at the wait after the last of `during` when the run is `cut`. */
class Cut extends Error {}

/** `odin run ...args` in the worktree. A short sleep does the next of `during`, which
    stays for the next sleep when it returns false; a long one only counts, as if it
    passed, and moves the clock by `jump` until the next short one, as when the computer
    slept. `wait` stands for the wait that Ctrl+C can end, when given; `cut` ends the run
    as a kill would, once `during` is done. */
const run = (
	w,
	during = [],
	{ wait, args = [], jump = 0, cut = false } = {},
) => {
	const said = [];
	const time = clockOf(during, { jump, cut });
	const outcome = runFeature(args, {
		cwd: w.dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: time.now,
		...(wait === undefined ? {} : { wait }),
		sleep: time.sleep,
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	const { waits } = time;
	return { exitCode, envelope, said, waits, text: outcome.text ?? "" };
};

/** The clock and the sleep of a run (see run). */
const clockOf = (during, { jump, cut }) => {
	const left = [...during];
	const waits = [];
	const end = Date.now() + scaled(90_000);
	let ahead = 0;
	const step = () => {
		ahead = 0;
		if (left.length === 0 && cut) throw new Cut();
		if (left.length > 0 && left[0]() !== false) left.shift();
		nap();
	};
	return {
		waits,
		now: () => Date.now() + ahead,
		sleep: (ms) => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			if (ms <= SHORT_MS) return step();
			waits.push(ms);
			ahead += jump;
		},
	};
};

/** An act that waits, without blocking the run, until the fake got `n` calls. */
const atCall = (w, n, act) => () => {
	if (w.claude.calls().length < n) return false;
	act();
};

const logOf = (w) =>
	readFileSync(
		join(commonDirOf(w.dir), "odin", "run", cycleShardId(w.dir), "steps.jsonl"),
		"utf-8",
	)
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

/** The clock in Lisbon at `ms`: `{ hour, minute }`. */
const lisbonAt = (ms) => {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "Europe/Lisbon",
		hourCycle: "h23",
		hour: "numeric",
		minute: "numeric",
	}).formatToParts(ms);
	const get = (type) => Number(parts.find((part) => part.type === type).value);
	return { hour: get("hour"), minute: get("minute") };
};

const pad = (n) => String(n).padStart(2, "0");

/** `4pm`, for an hour of the day from 0 to 23. */
const hourText = (hour) =>
	`${hour % 12 === 0 ? 12 : hour % 12}${hour < 12 ? "am" : "pm"}`;

/** A whole hour of today or tomorrow in UTC, one to two hours from now. */
const soon = () => (new Date().getUTCHours() + 2) % 24;

const USAGE = {
	input_tokens: 1_200,
	output_tokens: 300,
	cache_read_input_tokens: 180_000,
	cache_creation_input_tokens: 500,
};

const slicePath = (w) => `${w.main}/${S1}`;

describe("at Claude's usage limit the run waits by itself", () => {
	it(
		"a limit with a reset time: it says when it goes on, waits, and the same session continues",
		() => {
			const w = toBuild();
			const { hour, minute } = lisbonAt(Date.now() + 90 * MIN);
			const twelve = hourText(hour).replace(/(?=[ap]m$)/, `:${pad(minute)}`);
			const { exitCode, envelope, said, waits } = run(w, [
				() => w.claude.called(1),
				() => w.claude.print(text("Working on the tests.")),
				() =>
					w.claude.limit(
						`You've hit your 5-hour limit · resets ${twelve} (Europe/Lisbon)`,
						{
							usage: { input_tokens: 1_000_000, output_tokens: 218_000 },
						},
					),
				atCall(w, 2, () => {
					build(w);
					w.claude.end("Done.", { usage: USAGE });
				}),
			]);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(said).toContain(
				`alpha s1: implement    Claude usage limit reached; going on by itself at ${pad(hour)}:${pad(minute)} (Europe/Lisbon), and another feature may start meanwhile. Stop with Ctrl+C.`,
			);
			expect(said).toContain(
				"alpha s1: implement    used 1.2M tokens this turn, 1.2M for this feature",
			);
			expect(said).toContain(
				"alpha s1: implement    used 2k tokens this turn (180k cached), 1.2M for this feature",
			);
			const total = waits.reduce((sum, ms) => sum + ms, 0);
			expect(total).toBeGreaterThan(30 * MIN);
			expect(total).toBeLessThanOrEqual(91 * MIN);
			const [one, two, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(two).toMatchObject({ turn: "--resume", id: one.id });
			expect(two.prompt.startsWith(CONTINUE)).toBe(true);
			const log = logOf(w);
			const [waited, ended, ...paused] = log.filter(
				(line) => line.event === "paused",
			);
			expect(paused).toEqual([]);
			expect(waited).toMatchObject({ id: one.id, turn: 1 });
			// The second ends the pause when the run takes its place again.
			expect(Date.parse(ended.until)).toBeLessThan(Date.parse(waited.until));
			expect(log.filter((line) => line.event === "ended")).toEqual([
				expect.objectContaining({ turn: 1, tokens: 1_218_000 }),
				expect.objectContaining({ turn: 2, tokens: 2_000, cached: 180_000 }),
			]);
		},
		TIMEOUT,
	);

	it(
		"the limit of one model waits like any other, and a weekday far away stops the run",
		() => {
			const w = toBuild();
			const { hour } = lisbonAt(Date.now() + 2 * 60 * MIN);
			const far = new Date(Date.now() + 3 * 24 * 60 * MIN);
			const weekday = "Sun Mon Tue Wed Thu Fri Sat".split(" ")[far.getUTCDay()];
			const { exitCode, envelope, said, waits } = run(w, [
				() => w.claude.called(1),
				() => w.claude.print(text("Working on the tests.")),
				() =>
					w.claude.limit(
						`You've hit your Opus limit · resets ${hourText(hour)} (Europe/Lisbon)\n/model to switch models`,
					),
				atCall(w, 2, () =>
					w.claude.limit(
						`You've hit your weekly limit · resets ${weekday} 11:00pm (UTC)`,
					),
				),
			]);
			expect(said).toContain(
				`alpha s1: implement    Claude usage limit reached; going on by itself at ${pad(hour)}:00 (Europe/Lisbon), and another feature may start meanwhile. Stop with Ctrl+C.`,
			);
			expect(waits.length).toBeGreaterThan(0);
			const [one, two, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(two).toMatchObject({ turn: "--resume", id: one.id });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toContain(
				`it resets at ${MONTHS[far.getUTCMonth()]} ${far.getUTCDate()} 23:00 (UTC), more than 12 h from now, so odin run stops instead of waiting. Run odin run again after that`,
			);
		},
		TIMEOUT,
	);

	it(
		"a limit seen long after it was said, as when the computer slept, goes on at once",
		() => {
			const w = toBuild();
			const words = `You've hit your limit · resets ${hourText(soon())} (UTC)`;
			let ahead = 0;
			const acts = [
				() => w.claude.called(1),
				() => {
					w.claude.print(text("Working on the tests."));
					w.claude.limit(words);
					ahead = 11 * 60 * MIN;
				},
				atCall(w, 2, () => {
					build(w);
					w.claude.end();
				}),
			];
			const said = [];
			const waits = [];
			runFeature([], {
				cwd: w.dir,
				env: w.claude.env,
				say: (line) => said.push(line),
				now: () => Date.now() + ahead,
				sleep: (ms) => {
					if (ms > SHORT_MS) waits.push(ms);
					else if (acts.length > 0 && acts[0]() !== false) acts.shift();
					nap();
				},
			});
			expect(said.join("\n")).toMatch(/has passed already, so it goes on in/);
			expect(waits).toHaveLength(1);
			expect(waits[0]).toBeLessThanOrEqual(MIN);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a reset time it cannot read: it tries again after 15 min, with the step's own prompt when nothing reached Claude",
		() => {
			const w = toBuild();
			const { exitCode, said, waits } = run(w, [
				() => w.claude.called(1),
				() => w.claude.limit("You've hit your limit"),
				atCall(w, 2, () => {
					build(w);
					w.claude.end();
				}),
			]);
			expect(exitCode).toBe(1);
			expect(said).toContain(
				"alpha s1: implement    Claude usage limit reached; its reset time cannot be read, so it tries again every 15 min, and another feature may start meanwhile. Stop with Ctrl+C.",
			);
			const total = waits.reduce((sum, ms) => sum + ms, 0);
			expect(total).toBeGreaterThan(14 * MIN);
			expect(total).toBeLessThanOrEqual(15 * MIN);
			const [one, two] = w.claude.calls();
			expect(two).toMatchObject({
				turn: "--session-id",
				prompt: `/odin:implement ${slicePath(w)}`,
			});
			expect(two.id).not.toBe(one.id);
		},
		TIMEOUT,
	);

	it(
		"a weekly limit more than 12 h away: it stops with the reset time instead of waiting",
		() => {
			const later = new Date(Date.now() + 3 * 24 * 60 * MIN);
			const day = `${MONTHS[later.getUTCMonth()]} ${later.getUTCDate()}`;
			const w = toBuild();
			const { exitCode, envelope, waits } = run(w, [
				() => w.claude.called(1),
				() =>
					w.claude.limit(
						`You've hit your weekly limit · resets ${day}, 11pm (UTC)`,
					),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				new RegExp(
					`^Claude usage limit reached; it resets at ${day} 23:00 \\(UTC\\), more than 12 h from now, so odin run stops instead of waiting\\. Run odin run again after that`,
				),
			);
			expect(waits).toEqual([]);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"the limit right after going on three times in a row: it stops and says so",
		() => {
			const w = toBuild();
			const words = `You've hit your limit · resets ${hourText(soon())} (UTC)`;
			const { exitCode, envelope } = run(w, [
				() => w.claude.called(1),
				() => w.claude.print(text("Working on the tests.")),
				() => w.claude.limit(words),
				atCall(w, 2, () => w.claude.limit(words)),
				atCall(w, 3, () => w.claude.limit(words)),
				atCall(w, 4, () => w.claude.limit(words)),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^Claude usage limit reached again right after going on, 3 times in a row; it resets at /,
			);
			const calls = w.claude.calls();
			expect(calls).toHaveLength(4);
			expect(new Set(calls.map(({ id }) => id)).size).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"an unrelated error is still a stop, as before",
		() => {
			const w = toBuild();
			const { exitCode, envelope, said, waits } = run(w, [
				() => w.claude.called(1),
				() =>
					w.claude.stop({
						lines: [
							result("API Error: 500 Internal server error", {
								is_error: true,
							}),
						],
					}),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/API Error: 500/);
			expect(said.join("\n")).not.toMatch(/usage limit/);
			expect(waits).toEqual([]);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("the tokens of a turn", () => {
	it(
		"usage that Claude does not give is unknown, not 0",
		() => {
			const w = toBuild();
			const { said } = run(w, [
				() => {
					w.claude.called(1);
					build(w);
					w.claude.end();
				},
			]);
			expect(said).toContain("alpha s1: implement    usage unknown");
			expect(said.join("\n")).not.toMatch(/ 0 tokens/);
			const [ended] = logOf(w).filter((line) => line.event === "ended");
			expect(ended.tokens).toBeNull();
		},
		TIMEOUT,
	);
});

describe("a weekly limit with a date, and Ctrl+C", () => {
	it(
		"a weekly limit whose date is less than 12 h away: it waits until then",
		() => {
			const at = new Date(Date.now() + 3 * 60 * MIN);
			const day = `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
			const hour = at.getUTCHours();
			const w = toBuild();
			const { said, waits } = run(w, [
				() => w.claude.called(1),
				() =>
					w.claude.limit(
						`You've hit your weekly limit · resets ${day}, ${hourText(hour)} (UTC)`,
					),
				atCall(w, 2, () => {
					build(w);
					w.claude.end();
				}),
			]);
			expect(said).toContain(
				`alpha s1: implement    Claude usage limit reached; going on by itself at ${pad(hour)}:00 (UTC), and another feature may start meanwhile. Stop with Ctrl+C.`,
			);
			const total = waits.reduce((sum, ms) => sum + ms, 0);
			expect(total).toBeGreaterThan(2 * 60 * MIN);
			expect(total).toBeLessThanOrEqual(3 * 60 * MIN + MIN);
		},
		TIMEOUT,
	);

	it(
		"Ctrl+C during the wait ends the run with its usual stop line",
		() => {
			const w = toBuild();
			const {
				exitCode,
				envelope,
				text: shown,
			} = run(
				w,
				[
					() => w.claude.called(1),
					() => w.claude.print(text("Working on the tests.")),
					() => w.claude.limit("You've hit your limit"),
				],
				{ wait: () => "interrupted" },
			);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({ stopped: "interrupted" });
			expect(shown).toMatch(
				/^STOP: stopped with Ctrl\+C while waiting for the Claude usage limit; run odin run again after the reset to start the step anew \(it asks first when the session did some work\), or odin run --answer-to=\w{8}\.1 --answer="go on" to let the same session go on\n/,
			);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.skipIf(process.platform === "win32")(
		"Ctrl+C in the terminal, as SIGINT to the run's process group, gives the same stop line",
		async () => {
			const w = toBuild();
			const child = spawn(process.execPath, [BIN, "run"], {
				cwd: w.dir,
				env: w.claude.env,
				stdio: ["ignore", "pipe", "pipe"],
				detached: true,
			});
			let out = "";
			let err = "";
			child.stdout.on("data", (chunk) => {
				out += chunk;
			});
			child.stderr.on("data", (chunk) => {
				err += chunk;
			});
			const closed = new Promise((resolve) => child.once("close", resolve));
			w.claude.called(1);
			w.claude.print(text("Working on the tests."));
			w.claude.limit("You've hit your limit");
			const end = Date.now() + scaled(60_000);
			while (!err.includes("Stop with Ctrl+C.")) {
				if (Date.now() > end) throw new Error(`the test: no wait in ${err}`);
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			// The line comes just before the sleep starts.
			await new Promise((resolve) => setTimeout(resolve, 500));
			process.kill(-child.pid, "SIGINT");
			expect(await closed).toBe(1);
			expect(out).toMatch(
				/^STOP: stopped with Ctrl\+C while waiting for the Claude usage limit/,
			);
		},
		TIMEOUT,
	);
});

describe("what the review asked to pin down", () => {
	const words = () =>
		`You've hit your limit · resets ${hourText(soon())} (UTC)`;

	it(
		"a sleep that breaks is no Ctrl+C: it stops with its own message",
		() => {
			const w = toBuild();
			const { exitCode, envelope } = run(
				w,
				[
					() => w.claude.called(1),
					() => w.claude.print(text("Working on the tests.")),
					() => w.claude.limit("You've hit your limit"),
				],
				{ wait: () => ({ broken: "spawn EPERM" }) },
			);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^the wait for the Claude usage limit could not sleep: spawn EPERM/,
			);
			expect(envelope.summary).not.toMatch(/Ctrl\+C/);
		},
		TIMEOUT,
	);

	it(
		"limits after turns in which the model answered do not count as in a row",
		() => {
			const w = toBuild();
			const working = (n) =>
				atCall(w, n, () => {
					w.claude.print(text("Working on the tests."));
					w.claude.limit(words());
				});
			const { exitCode, envelope } = run(w, [
				working(1),
				working(2),
				working(3),
				working(4),
				atCall(w, 5, () => {
					build(w);
					w.claude.end();
				}),
			]);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(w.claude.calls()).toHaveLength(5);
		},
		TIMEOUT,
	);

	it(
		"an answer that never reached Claude is taken back during the wait, and given again",
		() => {
			const w = toBuild();
			const asking = `I read the spec.\n\nODIN-QUESTION ${JSON.stringify({
				questions: [
					{
						question: "Which games?",
						header: "Games",
						multiSelect: false,
						options: [{ label: "Recent" }, { label: "Old" }],
					},
				],
			})}`;
			run(w, [() => w.claude.called(1), () => w.claude.end(asking)]);
			const answer = join(gitDirOf(w.dir), "odin", "last-answer.json");
			const during = [];
			const { exitCode } = run(
				w,
				[
					() => w.claude.called(2),
					() => w.claude.limit("You've hit your limit"),
					atCall(w, 3, () => {
						build(w);
						w.claude.end();
					}),
				],
				{
					args: ["--answer", "Recent"],
					wait: () => {
						during.push(existsSync(answer));
						return "rested";
					},
				},
			);
			expect(exitCode).toBe(1);
			expect(during).toHaveLength(15);
			expect(during).not.toContain(true);
			const [, two, three] = w.claude.calls();
			expect(three).toMatchObject({ turn: "--resume", id: two.id });
			expect(three.prompt).toBe(two.prompt);
			expect(JSON.parse(readFileSync(answer, "utf-8")).session_id).toBe(two.id);
		},
		TIMEOUT,
	);

	it(
		"a computer that slept during the wait goes on at once when it wakes",
		() => {
			const w = toBuild();
			const { waits } = run(
				w,
				[
					() => w.claude.called(1),
					() => w.claude.print(text("Working on the tests.")),
					() => w.claude.limit(words()),
					atCall(w, 2, () => {
						build(w);
						w.claude.end();
					}),
				],
				{ jump: 3 * 60 * MIN },
			);
			expect(waits).toHaveLength(1);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a turn followed again after a kill that hit the limit before Claude got its prompt stops at once",
		() => {
			const w = toBuild();
			expect(() => run(w, [() => w.claude.called(1)], { cut: true })).toThrow(
				Cut,
			);
			const { exitCode, envelope, waits } = run(w, [
				() => w.claude.limit(words()),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^You've hit your limit · resets .*\. Run odin run again after that to start the step anew$/,
			);
			expect(waits).toEqual([]);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a good result that only speaks of a limit, with a failed exit, is a stop as before",
		() => {
			const w = toBuild();
			const { exitCode, envelope, waits } = run(w, [
				() => w.claude.called(1),
				() => w.claude.stop({ lines: [result(words())], status: 3 }),
			]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/exit 3/);
			expect(waits).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("other limits, and the places of run.max_features", () => {
	it.each([
		"You've hit your context limit",
		"You've hit your rate limit · resets 6pm (UTC)",
	])(
		"%s is no usage limit: the run stops as before",
		(words) => {
			const w = toBuild();
			const { exitCode, waits, said } = run(w, [
				() => w.claude.called(1),
				() => w.claude.limit(words),
			]);
			expect(exitCode).toBe(2);
			expect(waits).toEqual([]);
			expect(said.join("\n")).not.toMatch(/usage limit/);
		},
		TIMEOUT,
	);

	it(
		"after the wait it takes a place again, and waits for one while none is free",
		() => {
			const w = toBuild();
			const other = `${dirname(w.dir)}/other`;
			git(w.main, "worktree", "add", "-q", "-b", "feat/other", other, "main");
			put(
				w.main,
				".odin/config.json",
				JSON.stringify({ version: 1, run: { max_features: 1 } }),
			);
			const folder = join(
				commonDirOf(w.main),
				"odin",
				"run",
				cycleShardId(other),
			);
			const lock = join(folder, "lock");
			mkdirSync(lock, { recursive: true });
			const owner = {
				pid: process.pid,
				host: hostname(),
				started_at: new Date(),
			};
			writeFileSync(join(lock, "owner.json"), JSON.stringify(owner));
			const turn = { id: "4f1c2b7e-0000-4000-8000-000000000000", turn: 1 };
			const line = (fields) => `${JSON.stringify({ ...turn, ...fields })}\n`;
			const later = new Date(Date.now() + 60 * MIN).toISOString();
			put(folder, "steps.jsonl", line({ event: "paused", until: later }));
			let naps = 0;
			const { exitCode, said } = run(
				w,
				[
					() => w.claude.called(1),
					() => w.claude.print(text("Working on the tests.")),
					() => w.claude.limit("You've hit your limit"),
					atCall(w, 2, () => {
						build(w);
						w.claude.end();
					}),
				],
				{
					wait: () => {
						naps += 1;
						// The other feature goes on while this one waits, and stops later.
						if (naps === 1)
							put(
								folder,
								"steps.jsonl",
								line({ event: "paused", until: new Date(0).toISOString() }),
							);
						if (naps === 17) rmSync(lock, { recursive: true, force: true });
						expect(w.claude.calls()).toHaveLength(1);
						return "rested";
					},
				},
			);
			expect(exitCode).toBe(1);
			expect(naps).toBe(17);
			expect(said.filter((text) => text.includes("run.max_features"))).toEqual([
				"alpha s1: implement    the usage limit has reset, but 1 feature runs already and run.max_features allows 1; it goes on when one stops. Stop with Ctrl+C.",
			]);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);
});
