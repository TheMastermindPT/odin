// tests/odin-run-interrupted.test.mjs: what `odin run` does when the newest session ended
// before its step was done (src/run-interrupted.ts, run-decision.ts). The rules behind
// every case: no second session starts over the work of the first until the developer
// chose that, once; nothing is asked when nothing is lost; and what cannot be read is
// broken, never "nothing to resume". The real `claude` is never called.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { fakeClaude, result, text, tool } from "./helpers/fake-claude.mjs";
import { commit, S1, withRunner, world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-interrupted-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const RESUME = "1. Resume the session";
const ANEW = "2. Start the step anew";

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

const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** `odin run --worktree=<linked> ...args` from the main checkout; without the worktree
    when `isBare`. `wait` stands for the wait at the usage limit. */
const run = (
	w,
	args = [],
	{ during = [], isBare = false, dir = w.dir, wait } = {},
) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(90_000);
	const outcome = runFeature(isBare ? args : [`--worktree=${dir}`, ...args], {
		cwd: w.main,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: Date.now,
		...(wait === undefined ? {} : { wait }),
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			nap();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "" };
};

const API_ERROR = result("API Error: 500", { is_error: true });
const WRITES = tool("Write", { file_path: "src/a.mjs" });

/** The nth call prints `lines` and dies of an API error. */
const dies = (w, n, ...lines) => ({
	during: [
		() => w.claude.called(n),
		() => w.claude.stop({ lines: [...lines, API_ERROR] }),
	],
});
/** The nth call ends well. */
const ends = (w, n, act = () => {}) => ({
	during: [
		() => {
			w.claude.called(n);
			act();
			w.claude.end();
		},
	],
});

/** A session that wrote a file and died; the stop of that run. */
const interrupted = (w) => {
	const outcome = run(w, [], dies(w, 1, WRITES));
	put(w.dir, "src/half.mjs", "export const half = 1;\n");
	return outcome;
};

/** The developer picks `label` in the window for the question of `stop`, and the window
    gives it to odin run. A label that is not Odin's is shown as the first option. */
const pick = (w, { envelope }, label) => {
	const { id, asked } = envelope.data;
	const { questions } = JSON.parse(asked);
	const [{ options }] = questions;
	if (!options.some((option) => option.label === label))
		options[0].label = label;
	const event = {
		hook_event_name: "PostToolUse",
		tool_name: "AskUserQuestion",
		tool_use_id: "toolu_window",
		session_id: "window",
		cwd: w.main,
		tool_input: { questions },
		tool_response: { answers: { [questions[0].question]: label } },
	};
	const { status } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
	});
	expect(status).toBe(0);
	const kept = run(w, [`--answer-to=${id}`, `--answer=${label}`], {
		isBare: true,
	});
	expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
	return kept;
};

const labelsOf = ({ envelope }) =>
	JSON.parse(envelope.data.asked).questions[0].options.map((o) => o.label);
const questionOf = ({ envelope }) =>
	JSON.parse(envelope.data.asked).questions[0].question;

const expectAsks = (outcome) => {
	expect(outcome.exitCode, JSON.stringify(outcome.envelope)).toBe(1);
	expect(outcome.envelope.data).toMatchObject({
		stopped: "person",
		state: "interrupted",
		id: expect.stringMatching(/^[0-9a-f]{8}\.d$/),
	});
	expect(validate(outcome.envelope.data, runCommand.dataSchema)).toEqual([]);
};

const runFolder = (w, dir = w.dir) =>
	join(commonDirOf(w.main), "odin", "run", cycleShardId(dir));
const logFile = (w) => join(runFolder(w), "steps.jsonl");

describe("a session that was interrupted during its step", () => {
	it(
		"the dry run names it, why it ended and both ways on; a run asks once, and goes on with it as chosen",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const [one] = w.claude.calls();
			const short = one.id.slice(0, 8);

			const dry = run(w, ["--dry-run"]);
			expect(dry.exitCode).toBe(0);
			expect(dry.envelope.data).toMatchObject({
				stopped: "dry-run",
				state: "interrupted",
			});
			expect(dry.text).toContain(`the session ${short} of alpha s1 implement`);
			expect(dry.text).toContain("API Error: 500");
			expect(dry.text).toContain(
				`odin run --answer-to=${short}.1 --answer="go on"`,
			);
			expect(dry.text).toMatch(/start the step anew/);

			const stop = run(w);
			expectAsks(stop);
			expect(labelsOf(stop)).toEqual([RESUME, ANEW]);
			expect(questionOf(stop)).toMatch(
				/API Error: 500.*1 uncommitted file is in the worktree/,
			);
			expect(questionOf(stop)).not.toContain("run odin run again");
			expect(w.claude.calls()).toHaveLength(1);
			expect(existsSync(join(runFolder(w), "lock"))).toBe(false);
			const { id } = stop.envelope.data;
			expect(run(w).envelope.data.id).toBe(id);

			const list = run(w, ["--questions"], { isBare: true });
			expect(list.envelope.data.questions).toMatchObject([
				{ kind: "decision", stage: "interrupted", id, worktree: w.dir },
			]);

			expect(pick(w, stop, RESUME).text).not.toMatch(/Carry it out/);
			expect(run(w, ["--questions"], { isBare: true }).text).toMatch(
				/answered already: 1\. Resume the session\. odin run --worktree/,
			);
			expect(run(w, ["--dry-run"]).text).toMatch(
				/would resume the session .* of alpha s1 implement/,
			);
			// It did not reach Claude: the choice stands, and is not asked again.
			const lost = run(w, [], {
				during: [() => w.claude.called(2), () => w.claude.stop({ lines: [] })],
			});
			expect(lost.exitCode).toBe(2);
			// Then it does, works, and dies again: that is another interruption.
			run(w, [], dies(w, 3, WRITES));
			const calls = w.claude.calls();
			expect(calls.map((c) => [c.turn, c.id])).toEqual([
				["--session-id", one.id],
				["--resume", one.id],
				["--resume", one.id],
			]);
			expect(calls[2].prompt).toMatch(/continue where you stopped/);
			const again = run(w);
			expectAsks(again);
			expect(again.envelope.data.id).not.toBe(id);
			expect(w.claude.calls()).toHaveLength(3);
		},
		TIMEOUT,
	);

	it(
		"anew as chosen: a fresh session, and no question about the old one after it",
		() => {
			const w = twoFeatures();
			interrupted(w);
			pick(w, run(w), ANEW);
			expect(run(w, ["--dry-run"]).text).toMatch(/would start a session with/);
			// The fresh one never reaches Claude, so the next is fresh too.
			run(w, [], {
				during: [() => w.claude.called(2), () => w.claude.stop({ lines: [] })],
			});
			run(w, [], ends(w, 3));
			const calls = w.claude.calls();
			expect(calls.map((c) => c.turn)).toEqual(Array(3).fill("--session-id"));
			expect(new Set(calls.map((c) => c.id)).size).toBe(3);
			expect(calls[2].prompt).toBe(`/odin:implement ${w.main}/${S1}`);
		},
		TIMEOUT,
	);

	it(
		"only Odin's own label is a choice: any other is kept, and asked again",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const stop = run(w);
			for (const label of ["1. Retomar a sessao", "Resume the session"]) {
				pick(w, stop, label);
				const again = run(w);
				expectAsks(again);
				expect(again.envelope.data.id).toBe(stop.envelope.data.id);
			}
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"the wait for the usage limit was ended with Ctrl+C: the next run asks, with the limit as the reason",
		() => {
			const w = twoFeatures();
			const { envelope } = run(w, [], {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(WRITES),
					() => w.claude.limit("You've hit your limit"),
				],
				wait: () => "interrupted",
			});
			expect(envelope.data.stopped).toBe("interrupted");
			const stop = run(w);
			expectAsks(stop);
			expect(questionOf(stop)).toContain("You've hit your limit");
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"its transcript is gone: it says so, and offers only the fresh start",
		() => {
			const w = twoFeatures();
			interrupted(w);
			pick(w, run(w), RESUME);
			rmSync(w.claude.transcripts, { recursive: true });
			const dry = run(w, ["--dry-run"]);
			expect(dry.text).toMatch(/cannot be resumed: its transcript is gone/);
			expect(dry.text).not.toContain("--answer=");
			const stop = run(w);
			expectAsks(stop);
			expect(questionOf(stop)).toMatch(/its transcript is gone/);
			expect(labelsOf(stop)).toEqual(["1. Start the step anew", "2. Not now"]);
			pick(w, stop, "2. Not now");
			expectAsks(run(w));
			pick(w, stop, "1. Start the step anew");
			run(w, [], ends(w, 2));
			expect(w.claude.calls()[1].turn).toBe("--session-id");
		},
		TIMEOUT,
	);

	it(
		"whether it can be resumed, or what was chosen, cannot be read: broken, and nothing starts",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const { transcripts } = w.claude;
			rmSync(transcripts, { recursive: true });
			writeFileSync(transcripts, "no folder");
			for (const args of [[], ["--dry-run"]]) {
				const { exitCode, envelope } = run(w, args);
				expect(exitCode).toBe(2);
				expect(envelope.summary).toMatch(
					/^cannot tell whether the session .* can be resumed: .*projects/,
				);
			}
			const list = run(w, ["--questions"], { isBare: true });
			expect(list.exitCode).toBe(2);
			expect(list.envelope.diagnostics.join("\n")).toMatch(
				/linked: cannot tell whether the session/,
			);

			rmSync(transcripts);
			const answer = git(w.dir, "rev-parse", "--absolute-git-dir").trim();
			put(answer, "odin/last-answer.json", "{");
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/last-answer\.json: not JSON/);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"it stops no other feature, and holds no place of run.max_features",
		() => {
			const w = twoFeatures();
			put(
				w.main,
				".odin/config.json",
				JSON.stringify({ version: 1, run: { max_features: 1 } }),
			);
			interrupted(w);
			expectAsks(run(w));
			const other = run(w, [], { dir: w.other });
			expect(other.exitCode, JSON.stringify(other.envelope)).toBe(1);
			expect(other.envelope.data.state).toBe("start");
		},
		TIMEOUT,
	);
});

describe("nothing is lost, so nothing is asked", () => {
	it(
		"a session that only spoke, also beside uncommitted files that are not its own",
		() => {
			const w = twoFeatures();
			put(w.dir, "src/mine.mjs", "export const mine = 1;\n");
			run(w, [], dies(w, 1, text("I will read the spec.")));
			run(w, [], ends(w, 2));
			const [one, two] = w.claude.calls();
			expect(two.turn).toBe("--session-id");
			expect(two.id).not.toBe(one.id);
			// One that ended well and recorded nothing is no interruption.
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
		},
		TIMEOUT,
	);

	it(
		"but an answer it got, or a log that does not say what it did, is asked about",
		() => {
			const w = twoFeatures();
			const asks = `ODIN-QUESTION ${JSON.stringify({ questions: [{ question: "Which?", header: "Games", multiSelect: false, options: [{ label: "Old" }, { label: "New" }] }] })}`;
			const { envelope } = run(w, [], {
				during: [() => w.claude.called(1), () => w.claude.end(asks)],
			});
			run(w, [`--answer-to=${envelope.data.id}`, "--answer=Old"], {
				...dies(w, 2, text("Old it is.")),
				isBare: true,
			});
			expectAsks(run(w));

			const v = twoFeatures();
			run(v, [], dies(v, 1, text("I will read the spec.")));
			const log = readFileSync(logFile(v), "utf-8");
			expect(log).toContain('"acted":false');
			writeFileSync(logFile(v), log.replace(',"acted":false', ""));
			expectAsks(run(v));
		},
		TIMEOUT,
	);

	it(
		"the records moved on, so odin next names another step",
		() => {
			const w = twoFeatures();
			run(w, [], {
				during: [
					() => {
						w.claude.called(1);
						commit(
							w.dir,
							"tests/a.test.mjs",
							'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
							"s1 tests",
						);
						commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
						w.claude.stop({ lines: [WRITES, API_ERROR] });
					},
				],
			});
			const { envelope } = run(w);
			expect(envelope.data.state).toBe("review-or-accept");
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
