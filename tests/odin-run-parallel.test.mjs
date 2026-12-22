// tests/odin-run-parallel.test.mjs: several features from one window in the main checkout
// (src/run-target.ts, run-decision.ts, run-limit.ts, run-load.ts, run-advice.ts). The
// rules behind every case: a line says which feature it is about; an answer counts only
// for the worktree and the decision it was given to; no more features run than the
// project allows; with one feature nothing changes. The real `claude` is never called.

import { spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { adviceFrom } from "../src/run-advice.ts";
import { loadEnv, workersFor } from "../src/run-load.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import { item, mapOf, putMap } from "./helpers/maps.mjs";
import { commit, S1, withRunner, world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-parallel-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const LIMIT = new URL("../src/run-limit.ts", import.meta.url).href;
const LOCK = new URL("../src/preserve-lock.ts", import.meta.url).href;
const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** Feature alpha to build in `linked`, and a worktree `other` with nothing in progress;
    the window stands in `main`. */
const twoFeatures = () => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	const other = `${root}/other`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	git(main, "worktree", "add", "-q", "-b", "feat/other", other, "main");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { root, main, dir, other, claude: fakeClaude(`${root}/bin`) };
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

/** `odin run ...args` from `dir` (the main checkout): exit code, envelope, lines. */
const run = (w, args = [], { dir = w.main, during = [] } = {}) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(90_000);
	const outcome = runFeature(args, {
		cwd: dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: Date.now,
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			nap();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "" };
};

/** The slice built by its session, from the window: the run stops at the acceptance. */
const builtToAccept = (w) =>
	run(w, [`--worktree=${w.dir}`], {
		during: [
			() => {
				w.claude.called(1);
				build(w);
				w.claude.end();
			},
		],
	});

/** What the cycle hook keeps when the developer picks `label` in the window at `cwd`. */
const answerInWindow = (cwd, asked, label) => {
	const { questions } = JSON.parse(asked);
	const event = {
		hook_event_name: "PostToolUse",
		tool_name: "AskUserQuestion",
		tool_use_id: "toolu_window",
		session_id: "window",
		cwd,
		tool_input: { questions },
		tool_response: { answers: { [questions[0].question]: label } },
	};
	const { status } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
	});
	expect(status).toBe(0);
};

const answerOf = (dir) => {
	const file = `${gitDirOf(dir)}/odin/last-answer.json`;
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : null;
};

const runFolder = (w, dir) =>
	join(commonDirOf(w.main), "odin", "run", cycleShardId(dir));

/** Says that an odin run works in `dir` now. */
const followed = (w, dir) => {
	const lock = join(runFolder(w, dir), "lock");
	mkdirSync(lock, { recursive: true });
	writeFileSync(
		join(lock, "owner.json"),
		JSON.stringify({
			pid: process.pid,
			host: hostname(),
			started_at: new Date(),
		}),
	);
};

describe("odin run --worktree, from the main checkout", () => {
	it(
		"runs that worktree's feature, every line begins with feature and slice, and the stop has an id",
		() => {
			const w = twoFeatures();
			const { exitCode, said, text, envelope } = builtToAccept(w);
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			expect(w.claude.calls()[0].cwd).toMatch(/linked$/);
			for (const line of [...said, ...text.trimEnd().split("\n")])
				expect(line).toMatch(/^alpha s1: /);
			const { id, asked } = envelope.data;
			expect(id).toMatch(/^[0-9a-f]{8}\.d$/);
			expect(text).toContain(
				`alpha s1: Answer with odin run --answer-to=${id}`,
			);
			expect(JSON.parse(asked).questions[0]).toMatchObject({
				header: id,
				question: expect.stringMatching(/^alpha s1: do you accept/),
			});
			expect(validate(envelope.data, runCommand.dataSchema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"refuses from another linked worktree and names the main checkout; refuses what is no worktree",
		() => {
			const w = twoFeatures();
			const there = run(w, [`--worktree=${w.dir}`], { dir: w.other });
			expect(there.exitCode).toBe(2);
			expect(there.envelope.summary).toContain(
				`start it from the main checkout, ${w.main}`,
			);
			for (const path of [`${w.root}/nowhere`, w.main])
				expect(run(w, [`--worktree=${path}`]).exitCode).toBe(2);
			expect(
				run(w, [`--worktree=${w.dir}`, "--answer-to=aaaaaaaa.1", "--answer=x"])
					.envelope.summary,
			).toMatch(/does not go with --answer-to/);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("a decision that no session asked", () => {
	it(
		"is in --questions after the window closed, and an answer in the window is kept for its worktree only",
		() => {
			const w = twoFeatures();
			const { envelope } = builtToAccept(w);
			const { id, asked } = envelope.data;
			const list = run(w, ["--questions"]);
			expect(list.exitCode).toBe(1);
			expect(list.envelope.data.questions).toMatchObject([
				{ kind: "decision", id, label: "alpha s1", worktree: w.dir },
			]);

			// An answer the hook did not see is refused, and nothing is kept.
			const unheard = run(w, [`--answer-to=${id}`, "--answer=Accept"]);
			expect(unheard.exitCode).toBe(2);
			expect(answerOf(w.dir)).toBe(null);

			answerInWindow(w.main, asked, "Accept");
			const wrong = run(w, [`--answer-to=${id}`, "--answer=Request changes"]);
			expect(wrong.envelope.summary).toMatch(/picked "Accept"/);
			const kept = run(w, [`--answer-to=${id}`, "--answer=Accept"]);
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			expect(kept.text).toMatch(/^KEPT: alpha s1: .*Accept/);
			expect(answerOf(w.dir)).toMatchObject({
				decision: { id, grants: "accept", feature: "alpha" },
			});
			expect(answerOf(w.main)).toBe(null);
			expect(answerOf(w.other)).toBe(null);
			expect(run(w, ["--questions"]).text).toContain(
				"answered already: Accept",
			);

			// Accepted from the window: the record has the human proof of that answer.
			const accepted = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.main);
			expect(accepted.decision).toBe("recorded");
			expect(accepted.record.provenance?.questions[0]).toMatchObject({
				header: id,
				answer: "Accept",
			});
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"an answer to another decision, or a panel about another feature, proves no acceptance",
		() => {
			const w = twoFeatures();
			const { envelope } = builtToAccept(w);
			const { id, asked } = envelope.data;
			answerInWindow(w.main, asked, "Request changes");
			run(w, [`--answer-to=${id}`, "--answer=Request changes"]);
			const refused = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.dir);
			expect(refused.record.provenance).toBe(null);
			expect(refused.record.provenance_note).toMatch(/another decision/);

			// A second feature's run: the window's own answer may be about it.
			put(
				runFolder(w, w.other),
				"steps.jsonl",
				`${JSON.stringify({ event: "command", label: "beta s1", next: "x", outcome: "ok" })}\n`,
			);
			answerInWindow(w.main, asked, "Accept");
			const fromWindow = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.main);
			expect(fromWindow.record.provenance).toBe(null);
		},
		TIMEOUT,
	);
});

describe("run.max_features", () => {
	it(
		"one more feature is refused, naming the running ones; the setting allows more",
		() => {
			const w = twoFeatures();
			followed(w, w.other);
			put(
				w.main,
				".odin/config.json",
				JSON.stringify({ version: 1, run: { max_features: 1 } }),
			);
			const refused = run(w, [`--worktree=${w.dir}`]);
			expect(refused.exitCode).toBe(2);
			expect(refused.envelope.summary).toMatch(
				/^1 feature runs already: other; run.max_features allows 1/,
			);
			expect(w.claude.calls()).toEqual([]);
			expect(existsSync(join(runFolder(w, w.dir), "lock"))).toBe(false);
			put(w.main, ".odin/config.json", JSON.stringify({ version: 1 }));
			run(w, [`--worktree=${w.dir}`], {
				during: [() => w.claude.called(1), () => w.claude.end()],
			});
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a feature that waits for Claude's usage limit to reset holds no place",
		() => {
			const w = twoFeatures();
			followed(w, w.other);
			put(
				w.main,
				".odin/config.json",
				JSON.stringify({ version: 1, run: { max_features: 1 } }),
			);
			const until = new Date(Date.now() + 60 * 60_000).toISOString();
			const turn = { id: "4f1c2b7e-0000-4000-8000-000000000000", turn: 1 };
			put(
				runFolder(w, w.other),
				"steps.jsonl",
				[
					{
						event: "starting",
						...turn,
						since: Date.now(),
						label: "beta s1",
						stage: "implement",
						next: "/odin:implement x",
						key: "k",
						answer: null,
					},
					{ event: "ended", ...turn, outcome: "usage limit", tokens: null },
					{ event: "paused", ...turn, until },
				]
					.map((line) => `${JSON.stringify(line)}\n`)
					.join(""),
			);
			run(w, [`--worktree=${w.dir}`], {
				during: [() => w.claude.called(1), () => w.claude.end()],
			});
			expect(w.claude.calls()).toHaveLength(1);
			const past = new Date(Date.now() - 60_000).toISOString();
			put(
				runFolder(w, w.other),
				"steps.jsonl",
				`${JSON.stringify({ event: "paused", ...turn, until: past })}\n`,
			);
			const refused = run(w, [`--worktree=${w.dir}`]);
			expect(refused.envelope.summary).toMatch(/^1 feature runs already/);
		},
		TIMEOUT,
	);

	it(
		"two starts at the same moment: one only gets through",
		async () => {
			const w = twoFeatures();
			const script = `
				import { startWithin } from ${JSON.stringify(LIMIT)};
				import { takeLock } from ${JSON.stringify(LOCK)};
				const [commonDir, root, folder] = process.argv.slice(1);
				const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
				try {
					startWithin({ commonDir, root }, 1, { take: () => { const lock = takeLock({ root: folder }, new Date(), "odin"); sleep(500); return lock; }, sleep });
					process.stdout.write("started");
					sleep(1500);
				} catch (error) { process.stdout.write(error.message); }`;
			const start = (dir) =>
				new Promise((done) => {
					const child = spawn(
						process.execPath,
						[
							"--input-type=module",
							"-e",
							script,
							commonDirOf(w.main),
							dir,
							runFolder(w, dir),
						],
						{ cwd: dir },
					);
					let out = "";
					child.stdout.on("data", (part) => {
						out += part;
					});
					child.stderr.on("data", (part) => {
						out += part;
					});
					child.once("close", () => done(out));
				});
			const outs = await Promise.all([start(w.dir), start(w.other)]);
			expect(outs.filter((out) => out === "started")).toHaveLength(1);
			expect(outs.find((out) => out !== "started")).toMatch(
				/1 feature runs already/,
			);
		},
		TIMEOUT,
	);
});

describe("the load on the computer", () => {
	it("workers are the cores less a quarter, shared by the features, at least 1", () => {
		expect(workersFor(12, 2)).toBe(4);
		expect(workersFor(12, 1)).toBe(9);
		expect(workersFor(6, 4)).toBe(1);
		expect(workersFor(1, 4)).toBe(1);
	});

	it(
		"a session gets the limits and a lower priority; Vitest's only where no file speaks of workers",
		() => {
			const w = twoFeatures();
			run(w, [`--worktree=${w.dir}`], {
				during: [() => w.claude.called(1), () => w.claude.end()],
			});
			const [call] = w.claude.calls();
			expect(call.load.pytest).toMatch(/^[1-9]\d*$/);
			expect(call.load.vitest).toBe(call.load.pytest);
			expect(call.priority).toBeGreaterThan(0);
			put(
				w.dir,
				"vitest.config.mjs",
				"export default { test: { fileParallelism: false } };\n",
			);
			expect(loadEnv({}, { root: w.dir, features: 2, cores: 12 })).toEqual({
				PYTEST_XDIST_AUTO_NUM_WORKERS: "4",
			});
			expect(
				loadEnv(
					{ pytest_xdist_auto_num_workers: "8" },
					{ root: w.dir, features: 2, cores: 12 },
				),
			).toEqual({});
		},
		TIMEOUT,
	);
});

describe("how many features are worth running", () => {
	it("says which steps can start and what the others wait for", () => {
		const map = mapOf("road", [
			item("a", { status: "done" }),
			item("b", { depends_on: ["a"] }),
			item("c"),
			item("d", { depends_on: ["b"] }),
			item("e", { depends_on: ["f"] }),
			item("f", { status: "doing" }),
			item("p", { kind: "epic", depends_on: ["d"] }),
			item("h", { owner: "human" }),
		]);
		expect(adviceFrom(map)).toBe(
			"map road: 2 can run now: b (Item b), c (Item c); under way: f; the others wait for b, f",
		);
		expect(adviceFrom(mapOf("road", [item("a", { status: "done" })]))).toBe(
			null,
		);
	});

	it(
		"is said before a start from the window, and nothing without a map",
		() => {
			const w = twoFeatures();
			const dry = (args) => run(w, [...args, "--dry-run"]).said;
			expect(dry([`--worktree=${w.dir}`])).toEqual([]);
			putMap(w.main, "road", mapOf("road", [item("a"), item("b")]));
			expect(dry([`--worktree=${w.dir}`])).toEqual([
				"linked: advice       map road: 2 can run now: a (Item a), b (Item b)",
			]);
			expect(dry([])).toEqual([]);
		},
		TIMEOUT,
	);
});
