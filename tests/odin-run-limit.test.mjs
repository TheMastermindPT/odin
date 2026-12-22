// tests/odin-run-limit.test.mjs: `odin run` at Claude's usage limit, and the tokens it
// says a turn used (src/run.ts, run-pause.ts, run-usage.ts, run-watch.ts). A fake `claude`
// plays the session (helpers/fake-claude.mjs); the real one is never called. A long wait
// of the run moves its clock instead of the test's: the run sleeps, it never spins.
// The rules behind every case: only a clear limit message makes the run wait; it waits
// on its own and goes on with the same session; it never waits more than 12 h, nor
// forever; and usage that Claude did not give is unknown, never 0.

import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { CONTINUE } from "../src/run-pause.ts";
import { fakeClaude, result, text } from "./helpers/fake-claude.mjs";
import { commit, S1, withRunner, world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-limit-");
afterEach(clean);

const MIN = 60_000;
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

/** `odin run` in the worktree. A short sleep does the next of `during`, which stays
    for the next sleep when it returns false; a long one moves the run's clock. */
const run = (w, during = []) => {
	const said = [];
	const left = [...during];
	const waits = [];
	const end = Date.now() + scaled(90_000);
	let skipped = 0;
	const outcome = runFeature([], {
		cwd: w.dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: () => Date.now() + skipped,
		sleep: (ms) => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			if (ms > SHORT_MS) {
				waits.push(ms);
				skipped += ms;
				return;
			}
			if (left.length > 0 && left[0]() !== false) left.shift();
			nap();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, waits, text: outcome.text ?? "" };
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
			const hour = soon();
			const { exitCode, envelope, said, waits } = run(w, [
				() => w.claude.called(1),
				() => w.claude.print(text("Working on the tests.")),
				() =>
					w.claude.limit(
						`You've hit your limit · resets ${hourText(hour)} (UTC)`,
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
			const hh = String(hour).padStart(2, "0");
			expect(said).toContain(
				`alpha s1: implement    Claude usage limit reached; going on by itself at ${hh}:00 (UTC). Stop with Ctrl+C.`,
			);
			expect(said).toContain(
				"alpha s1: implement    used 1.2M tokens this turn, 1.2M for this feature",
			);
			expect(said).toContain(
				"alpha s1: implement    used 182k tokens this turn, 1.4M for this feature",
			);
			const total = waits.reduce((sum, ms) => sum + ms, 0);
			expect(total).toBeGreaterThan(30 * MIN);
			expect(total).toBeLessThanOrEqual(2 * 60 * MIN + MIN);
			const [one, two, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(two).toMatchObject({ turn: "--resume", id: one.id });
			expect(two.prompt.startsWith(CONTINUE)).toBe(true);
			const log = logOf(w);
			expect(log.filter((line) => line.event === "paused")).toEqual([
				expect.objectContaining({
					id: one.id,
					turn: 1,
					until: expect.any(String),
				}),
			]);
			expect(log.filter((line) => line.event === "ended")).toEqual([
				expect.objectContaining({ turn: 1, tokens: 1_218_000 }),
				expect.objectContaining({ turn: 2, tokens: 182_000 }),
			]);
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
				"alpha s1: implement    Claude usage limit reached; its reset time cannot be read, so it tries again every 15 min. Stop with Ctrl+C.",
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
