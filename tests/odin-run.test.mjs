// tests/odin-run.test.mjs: `odin run` moves one feature from step to step (src/run.ts).
// A fake `claude` program plays the host (helpers/fake-claude.mjs); the real one is never
// called. `during` is what happens while the runner waits: one function per wait. The
// rule behind every case: nothing starts but what `odin next` named, and nothing that
// cannot be read or told ever counts as finished.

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
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import {
	BLOCKED,
	DONE,
	fakeClaude,
	NO_PROCESS,
	WORKING,
} from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	S1,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-");
afterEach(clean);

const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));

/** Feature alpha, slice s1 approved and not built, with a linked worktree on its build
    branch, where `odin next` says /odin:implement; and the fake host. */
const toBuild = (slice = {}) => {
	const root = temp();
	const w = world(root, { build: false, slice });
	git(w.dir, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(w.dir, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(w.dir);
	cpSync(`${w.dir}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { ...w, main: w.dir, dir, claude: fakeClaude(`${root}/bin`) };
};

const slicePath = (w) => `${w.main}/${S1}`;

/** What a session that builds s1 leaves: its tests, then its code. */
const build = (w) => {
	commit(
		w.dir,
		"tests/a.test.mjs",
		'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
		"s1 tests",
	);
	return commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
};

/** `odin run ...args` in the world's worktree: exit code, envelope and printed lines. */
const run = (w, { args = [], during = [], dir = w.dir, startMs } = {}) => {
	const said = [];
	const left = [...during];
	const result = runFeature(args, {
		cwd: dir,
		env: w.claude.env,
		startMs,
		say: (line) => said.push(line),
		sleep: () => {
			const act = left.shift();
			if (act === undefined) throw new Error("the test: still waiting");
			act();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, result);
	return { exitCode, envelope, said, text: result.text ?? "", left };
};

const started = (w) => w.claude.calls().filter((c) => c.args[0] === "--bg");
const runDir = (w) =>
	join(commonDirOf(w.dir), "odin", "run", cycleShardId(w.dir));
const logOf = (w) =>
	readFileSync(join(runDir(w), "run.jsonl"), "utf-8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

/** A question of the watched session, or of its fork `agent`, as the cycle hook stores
    it. */
const ask = (w, fields = {}) =>
	put(
		commonDirOf(w.dir),
		"odin/asks/q.json",
		JSON.stringify({
			at: Date.now(),
			session_id: "session-1",
			worktree: w.dir,
			branch: "feat/s1",
			...fields,
		}),
	);

describe("a whole slice", () => {
	it(
		"R1 R2 one session builds it, the gates run without one, and it stops at the acceptance",
		() => {
			const w = toBuild();
			const { exitCode, envelope, said, text } = run(w, {
				during: [
					() => {},
					() => {
						build(w);
						w.claude.set(DONE);
					},
				],
			});
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(started(w)).toEqual([
				{
					args: [
						"--bg",
						"--name",
						"odin alpha s1 implement",
						`/odin:implement ${slicePath(w)}`,
					],
					cwd: expect.stringMatching(/linked$/),
				},
			]);
			expect(said).toEqual([
				"alpha s1: implement    starting a session",
				"alpha s1: implement    started (claude attach aaaa0001)",
				expect.stringMatching(
					/^Ctrl\+C ends only odin run; .*claude stop aaaa0001/,
				),
				expect.stringMatching(/^alpha s1: implement {4}finished, \d+ s$/),
				"alpha s1: preflight    running",
				"alpha s1: preflight    ok",
				"alpha s1: reprove-red  running",
				"alpha s1: reprove-red  ok",
				"alpha s1: reprove-red  running",
				"alpha s1: reprove-red  ok",
			]);
			expect(text).toMatch(
				/^STOP: odin next cannot tell whether the candidate review of s1 .*accepts it/,
			);
			expect(envelope.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
			});
			expect(envelope.data.steps.map((s) => s.outcome)).toEqual([
				"finished",
				"ok",
				"ok",
				"ok",
			]);
			expect(validate(envelope.data, runCommand.dataSchema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"R3 a person's step starts nothing and says what to decide",
		() => {
			const w = toBuild();
			approved(w.main, S1, sliceText(), ["parse-v1"]);
			put(w.main, S1, sliceText({ ids: ["B1", "B2", "B3"] }));
			const { exitCode, envelope, text, said } = run(w);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({ stopped: "person", steps: [] });
			expect(text).toMatch(/^STOP: the developer re-approves or revises /);
			expect(said).toEqual([]);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"R11 --dry-run names the step and starts nothing, writes nothing",
		() => {
			const w = toBuild();
			const { exitCode, text } = run(w, { args: ["--dry-run"] });
			expect(exitCode).toBe(0);
			expect(text).toBe(
				`DRY RUN: would start a session with /odin:implement ${slicePath(w)}\n`,
			);
			expect(w.claude.calls()).toEqual([]);
			expect(existsSync(runDir(w))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"--max-steps stops before the next step",
		() => {
			const w = toBuild();
			const { exitCode, text } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						build(w);
						w.claude.set(DONE);
					},
				],
			});
			expect(exitCode).toBe(1);
			expect(text).toMatch(
				/^STOP: 1 step ran \(--max-steps\); next is odin preflight/,
			);
			for (const bad of ["0", "-1", "x", "1.5"])
				expect(run(w, { args: [`--max-steps=${bad}`] }).exitCode).toBe(2);
		},
		TIMEOUT,
	);
});

describe("R4 R13 a session that waits for the developer is never finished", () => {
	const waitLine = (text) =>
		`alpha s1: implement    waiting for you: ${text}   -> claude attach aaaa0001`;
	const waits = (said) => said.filter((line) => line.includes("waiting"));

	it(
		"blocked: one attach line, again only after it worked on and blocked anew",
		() => {
			const w = toBuild();
			const { said, left } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => w.claude.set(BLOCKED),
					() => {},
					() => w.claude.set(WORKING),
					() => w.claude.set({ ...BLOCKED, waitingFor: "permission prompt" }),
					() => {
						build(w);
						w.claude.set(DONE);
					},
				],
			});
			expect(waits(said)).toEqual([
				waitLine("input needed"),
				waitLine("permission prompt"),
			]);
			expect(left).toEqual([]);
		},
		TIMEOUT,
	);

	it.each([
		["its own question", {}],
		["a question its fork asked", { agent_id: "f1" }],
	])(
		"done, with %s still open: it waits, and goes on once the question ended",
		(_, fields) => {
			const w = toBuild();
			let marker;
			const { said, left, exitCode } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						build(w);
						marker = ask(w, fields);
						w.claude.set(DONE);
					},
					() => {},
					() => {},
					() =>
						put(
							commonDirOf(w.dir),
							"odin/cycles.jsonl",
							`${JSON.stringify({
								v: 1,
								time: new Date(Date.now() + 1000).toISOString(),
								branch: "feat/s1",
								event: "edit",
								kind: "source",
								session: "session-1",
								...fields,
							})}\n`,
						),
				],
			});
			expect(existsSync(marker)).toBe(true);
			expect(waits(said)).toEqual([waitLine("an open question")]);
			expect(left).toEqual([]);
			expect(exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a question of another session does not hold it",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						build(w);
						ask(w, { session_id: "someone-else" });
						w.claude.set(DONE);
					},
				],
			});
			expect(waits(said)).toEqual([]);
			expect(said.at(-1)).toContain("finished");
		},
		TIMEOUT,
	);

	it(
		"an ask marker that cannot be read stops it, exit 2",
		() => {
			const w = toBuild();
			const { exitCode, envelope } = run(w, {
				during: [
					() => {
						put(commonDirOf(w.dir), "odin/asks/q.json", "{");
						w.claude.set(DONE);
					},
				],
			});
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/cannot tell whether session aaaa0001 .*q\.json unreadable/,
			);
		},
		TIMEOUT,
	);
});

describe("R5 the same answer twice", () => {
	it(
		"a session that recorded nothing stops the run, and no second one starts",
		() => {
			const w = toBuild();
			const { exitCode, envelope, text } = run(w, {
				during: [() => w.claude.set(DONE)],
			});
			expect(exitCode).toBe(1);
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(text).toMatch(
				/^STOP: nothing changed: odin next still says \/odin:implement .*; read what happened with claude attach aaaa0001/,
			);
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("R6 what is not a known good answer is never finished", () => {
	const odd = [
		[
			"failed",
			(c) => c.set({ state: "failed", status: undefined }),
			/session aaaa0001 failed/,
		],
		[
			"stopped",
			(c) => c.set({ state: "stopped", status: undefined }),
			/session aaaa0001 was stopped/,
		],
		[
			"gone from the list",
			(c) => c.drop(),
			/session aaaa0001 is no longer listed/,
		],
		[
			"an unknown state",
			(c) => c.set({ state: "resting" }),
			/unknown state "resting"/,
		],
		["no state", (c) => c.set({ state: undefined }), /unknown state undefined/],
		[
			"an unknown status",
			(c) => c.set({ ...DONE, status: "asleep" }),
			/unknown status "asleep"/,
		],
		[
			"done with no session id",
			(c) => c.set({ ...DONE, sessionId: undefined }),
			/no sessionId/,
		],
	];

	it.each(odd)(
		"%s: its own message, exit 2",
		(_, change, message) => {
			const w = toBuild();
			const { exitCode, envelope, said } = run(w, {
				during: [() => change(w.claude)],
			});
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(message);
			expect(said.join("\n")).not.toContain("finished");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["text that is no JSON", "Sessions: 1", /printed no JSON/],
		["JSON that is no list", "{}", /printed no list/],
	])(
		"%s: asked again a few times, then a stop that says the session goes on",
		(_, raw, message) => {
			const w = toBuild();
			const pause = () => {};
			const { exitCode, envelope, left } = run(w, {
				during: [() => w.claude.answer({ raw }), pause, pause, pause],
			});
			expect(exitCode).toBe(2);
			expect(left).toEqual([]);
			expect(envelope.summary).toMatch(message);
			expect(envelope.summary).toMatch(/run odin run again/);
			expect(envelope.summary).toMatch(/a session that works goes on/);
			w.claude.answer({ raw: undefined });
			expect(run(w, { during: [() => w.claude.set(DONE)] }).said[0]).toContain(
				"watching again (claude attach aaaa0001)",
			);
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"one bad answer of the list does not end the run",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.answer({ raw: "busy, try later" }),
					() => {
						w.claude.answer({ raw: undefined });
						w.claude.set(DONE);
					},
				],
			});
			expect(said.at(-1)).toMatch(/finished/);
		},
		TIMEOUT,
	);

	it(
		"done while its process is still busy goes on waiting",
		() => {
			const w = toBuild();
			const { left } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => w.claude.set({ ...DONE, status: "busy" }),
					() => {
						build(w);
						w.claude.set(DONE);
					},
				],
			});
			expect(left).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("R7 one run per worktree", () => {
	const lockWith = (w, pid) => {
		const dir = join(runDir(w), "lock");
		mkdirSync(dir, { recursive: true });
		const owner = { pid, host: hostname(), started_at: new Date() };
		writeFileSync(join(dir, "owner.json"), JSON.stringify(owner));
		return dir;
	};

	it(
		"a second one is refused while the first lives",
		() => {
			const w = toBuild();
			const lock = lockWith(w, process.pid);
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^odin: another odin run is in progress \(pid \d+\)/,
			);
			expect(envelope.diagnostics.join("\n")).toContain("lock: ");
			expect(w.claude.calls()).toEqual([]);
			expect(existsSync(lock)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a dead one's lock is cleared, and the lock is gone after a run",
		() => {
			const w = toBuild();
			const lock = lockWith(w, 2 ** 30);
			const { exitCode, envelope } = run(w, {
				during: [() => w.claude.set(DONE)],
			});
			expect(exitCode).toBe(1);
			expect(envelope.diagnostics.join("\n")).toMatch(/cleared a stale lock/);
			expect(existsSync(lock)).toBe(false);
		},
		TIMEOUT,
	);
});

describe("a session that takes long is not waited on in silence", () => {
	const MIN = 12;
	const quiet = (count) => Array.from({ length: count }, () => () => {});

	it(
		"at work with no process: one line to look, after a few minutes",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.set(NO_PROCESS),
					...quiet(3 * MIN - 1),
					() => {},
					...quiet(MIN),
					() => w.claude.set(DONE),
				],
			});
			expect(said.filter((line) => line.includes("nothing runs"))).toEqual([
				"alpha s1: implement    nothing runs for 3 min, though it reads as working   -> claude attach aaaa0001",
			]);
		},
		TIMEOUT,
	);

	it(
		"busy: a line every ten minutes",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [...quiet(21 * MIN), () => w.claude.set(DONE)],
			});
			expect(said.filter((line) => line.includes("still"))).toEqual([
				"alpha s1: implement    still working, 10 min",
				"alpha s1: implement    still working, 20 min",
			]);
		},
		TIMEOUT,
	);
});

describe("a session that works again is never joined by a second one", () => {
	/** A run that ended, its session started and with nothing recorded. */
	const ended = (how = DONE) => {
		const w = toBuild();
		run(w, { during: [() => w.claude.set(how)] });
		expect(logOf(w).at(-1).event).toBe("ended");
		return w;
	};
	const FAILED = { state: "failed", status: undefined };
	const STOPPED = { state: "stopped", status: undefined };

	it.each([
		["done, then working", DONE, WORKING],
		["done, then working with no process", DONE, NO_PROCESS],
		["done, then blocked", DONE, BLOCKED],
		["done, with its process busy", DONE, { ...DONE, status: "busy" }],
		["failed, then working", FAILED, WORKING],
		["failed, with its process busy", FAILED, { ...FAILED, status: "busy" }],
		["stopped, then waiting", STOPPED, { ...STOPPED, status: "waiting" }],
	])(
		"%s: the next run watches it",
		(_, how, again) => {
			const w = ended(how);
			w.claude.set(again);
			expect(run(w, { args: ["--dry-run"] }).text).toMatch(
				/^DRY RUN: would watch session aaaa0001 /,
			);
			const { said, envelope } = run(w, {
				during: [() => w.claude.set(DONE)],
			});
			expect(said[0]).toContain("watching again (claude attach aaaa0001)");
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"done with a question still open: the next run watches it",
		() => {
			const w = ended();
			const other = `${w.dir}/../elsewhere`;
			mkdirSync(other);
			const marker = ask(w, { worktree: other });
			const { said } = run(w, { during: [() => rmSync(marker)] });
			expect(said[0]).toContain("watching again (claude attach aaaa0001)");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"killed while it watched it again: the next run still knows it was at work",
		() => {
			const w = ended();
			w.claude.set(WORKING);
			expect(() => run(w)).toThrow("still waiting");
			w.claude.set(DONE);
			expect(run(w).envelope.data.stopped).toBe("nothing-changed");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["done and idle", (c) => c.set(DONE)],
		["failed", (c) => c.set(FAILED)],
		["stopped", (c) => c.set(STOPPED)],
		["gone", (c) => c.drop()],
	])(
		"%s: the next run starts a new one",
		(_, change) => {
			const w = ended();
			change(w.claude);
			expect(() => run(w)).toThrow("still waiting");
			expect(started(w)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a refused start does not hide the session before it",
		() => {
			const w = ended();
			w.claude.answer({ refuse: "Error: Workspace not trusted." });
			expect(run(w).exitCode).toBe(2);
			w.claude.answer({ refuse: undefined });
			w.claude.set(WORKING);
			expect(() => run(w)).toThrow("still waiting");
			expect(w.claude.sessions()).toHaveLength(1);
			expect(started(w)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a start that made no session does not hide the one before it",
		() => {
			const w = ended();
			w.claude.answer({ refuse: "lost the connection" });
			expect(run(w).exitCode).toBe(2);
			w.claude.answer({ refuse: undefined });
			expect(run(w).envelope.summary).toMatch(/is not listed/);
			w.claude.set(WORKING);
			expect(() => run(w)).toThrow("still waiting");
			expect(w.claude.sessions()).toHaveLength(1);
			expect(started(w)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"opened again while a later step ran: it is watched before the next session starts",
		() => {
			const w = toBuild();
			const { left } = run(w, {
				args: ["--max-steps", "3"],
				during: [
					() => {
						commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
						w.claude.set(DONE);
						// The first list call after this one finishes the step; the next one
						// is the look before another start.
						w.claude.answer({ later: [2, WORKING] });
					},
					() => w.claude.set(DONE),
				],
			});
			expect(left).toEqual([]);
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("a start that did not say how it went", () => {
	const lastEvent = (w) => logOf(w).at(-1).event;

	it(
		"exit 1 although the session was made: the next run finds it by its name",
		() => {
			const w = toBuild();
			w.claude.answer({ failAfter: "lost the connection" });
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/lost the connection.*may be at work all the same/,
			);
			expect(lastEvent(w)).toBe("starting");
			const { said } = run(w, { during: [() => w.claude.set(DONE)] });
			expect(said[0]).toContain("watching again (claude attach aaaa0001)");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"no answer in time is unknown, never not started",
		() => {
			const w = toBuild();
			w.claude.answer({ hang: 120_000 });
			const { exitCode, envelope, said } = run(w, { startMs: scaled(8_000) });
			expect(exitCode).toBe(2);
			expect(said).toEqual(["alpha s1: implement    starting a session"]);
			expect(envelope.summary).toMatch(
				/no answer in time.*background service.*may be at work all the same/,
			);
			expect(lastEvent(w)).toBe("starting");
			const next = run(w, { during: [() => w.claude.set(DONE)] });
			expect(next.said[0]).toContain("watching again (claude attach aaaa0001)");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("R8 after a kill during a step", () => {
	it(
		"the next run watches the same session and starts no second one",
		async () => {
			const w = toBuild();
			const child = spawn(process.execPath, [BIN, "run"], {
				cwd: w.dir,
				env: w.claude.env,
				stdio: ["ignore", "ignore", "pipe"],
			});
			await new Promise((resolve, reject) => {
				let text = "";
				child.stderr.on("data", (chunk) => {
					text += chunk;
					if (text.includes("Ctrl+C")) resolve();
				});
				child.on("exit", () => reject(new Error(`ended early: ${text}`)));
			});
			const gone = new Promise((resolve) => child.once("close", resolve));
			child.removeAllListeners("exit");
			child.kill("SIGKILL");
			await gone;
			const { said, left } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						build(w);
						w.claude.set(DONE);
					},
				],
			});
			expect(said[0]).toBe(
				"alpha s1: implement    watching again (claude attach aaaa0001)",
			);
			expect(said.at(-1)).toMatch(/finished/);
			expect(left).toEqual([]);
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	/** A run stopped during its session's step. */
	const stoppedRun = () => {
		const w = toBuild();
		expect(() => run(w)).toThrow("still waiting");
		return w;
	};

	it(
		"killed before it noted the session: it is found again by its name",
		() => {
			const w = stoppedRun();
			const file = join(runDir(w), "run.jsonl");
			const [starting] = readFileSync(file, "utf-8").split("\n");
			expect(JSON.parse(starting).event).toBe("starting");
			writeFileSync(file, `${starting}\n`);
			const { said } = run(w, { during: [() => w.claude.set(DONE)] });
			expect(said[0]).toContain("watching again (claude attach aaaa0001)");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["another name", () => ({ name: "someone else" })],
		["another folder", (w) => ({ cwd: w.main })],
		["an earlier start", () => ({ startedAt: 1 })],
	])(
		"found by its name, never a session with %s",
		(_, other) => {
			const w = stoppedRun();
			const file = join(runDir(w), "run.jsonl");
			const [starting] = readFileSync(file, "utf-8").split("\n");
			writeFileSync(file, `${starting}\n`);
			const [own] = w.claude.sessions();
			const stranger = { ...own, id: "bbbb0001", ...other(w) };
			w.claude.answer({ sessions: [stranger, { ...own, ...DONE }] });
			const { said } = run(w);
			expect(said[0]).toContain("watching again (claude attach aaaa0001)");
			w.claude.answer({ sessions: [stranger] });
			writeFileSync(file, `${starting}\n`);
			expect(run(w).envelope.summary).toMatch(/is not listed/);
		},
		TIMEOUT,
	);

	it(
		"a session that is gone by then: the records decide",
		() => {
			const w = stoppedRun();
			build(w);
			w.claude.drop();
			const { said, envelope } = run(w);
			expect(said[0]).toMatch(
				/implement {4}session aaaa0001 is not listed; going by the records/,
			);
			expect(envelope.data.state).toBe("review-or-accept");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["its id was noted", 2],
		["only its start was noted", 1],
	])(
		"not listed, the records did not move, %s: one stop to look, and only a further run starts it",
		(_, kept) => {
			const w = stoppedRun();
			const file = join(runDir(w), "run.jsonl");
			const lines = readFileSync(file, "utf-8").split("\n").slice(0, kept);
			writeFileSync(file, `${lines.join("\n")}\n`);
			w.claude.drop();
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(1);
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(envelope.summary).toMatch(
				/is not listed\. Check with claude agents/,
			);
			expect(started(w)).toHaveLength(1);
			run(w, { during: [() => w.claude.set(DONE)] });
			expect(started(w)).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a session that had recorded nothing is not started again",
		() => {
			const w = stoppedRun();
			w.claude.set(DONE);
			const { envelope } = run(w);
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a log line that cannot be read stops it, exit 2",
		() => {
			const w = stoppedRun();
			writeFileSync(join(runDir(w), "run.jsonl"), '{"event":"star');
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/cannot tell the last step: .*run\.jsonl/,
			);
			expect(started(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"each step is one line of the log, without the prompt's outcome guessed",
		() => {
			const w = toBuild();
			run(w, { during: [() => w.claude.set(DONE)] });
			expect(logOf(w).map((l) => [l.event, l.id, l.outcome])).toEqual([
				["starting", undefined, undefined],
				["started", "aaaa0001", undefined],
				["ended", "aaaa0001", "finished"],
			]);
		},
		TIMEOUT,
	);
});

describe("R9 a host that cannot start says the fix, exit 2", () => {
	it(
		"a folder that is not trusted",
		() => {
			const w = toBuild();
			w.claude.answer({ refuse: "Error: Workspace not trusted." });
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^Claude Code does not trust this folder yet: run claude in .*linked once, accept, then run odin run again$/,
			);
			// Nothing started, so the next run starts it.
			w.claude.answer({ refuse: undefined });
			run(w, { during: [() => w.claude.set(DONE)] });
			expect(started(w)).toHaveLength(2);
			expect(w.claude.sessions()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"no claude on PATH",
		() => {
			const w = toBuild();
			w.claude.env.PATH = dirname(process.execPath);
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^there is no claude command on PATH: install Claude Code/,
			);
		},
		TIMEOUT,
	);

	it(
		"any other failure, in its own words, and an answer that names no session",
		() => {
			const w = toBuild();
			w.claude.answer({ refuse: "boom" });
			expect(run(w).envelope.summary).toMatch(
				/^claude could not start a session: boom; /,
			);
			const other = toBuild();
			other.claude.answer({ said: "started something" });
			expect(run(other).envelope.summary).toMatch(/named no session/);
		},
		TIMEOUT,
	);
});

describe("where it does not go", () => {
	it(
		"R12 a flat design is refused and nothing starts",
		() => {
			const root = temp();
			const dir = ignoredOdinRepo(root);
			approved(
				dir,
				".odin/artifacts/designs/x.md",
				sliceText({ branch: "main", buildBranch: "", contracts: ["x-v1"] }),
				["x-v1"],
			);
			const w = { dir, claude: fakeClaude(`${root}/bin`) };
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/^odin run does not take a flat design/);
			expect(envelope.summary).toContain("designs/x.md");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"the main checkout: a background session would edit a worktree of its own",
		() => {
			const w = toBuild();
			git(w.main, "worktree", "remove", "--force", w.dir);
			git(w.main, "switch", "-q", "feat/s1");
			const { exitCode, envelope } = run(w, { dir: w.main });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/needs a linked worktree/);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"what odin next cannot tell is passed on, exit 2",
		() => {
			const w = toBuild({ contracts: ["parse-v1", "other"] });
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^odin next: cannot tell the contract of /,
			);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});
