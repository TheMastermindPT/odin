// tests/odin-run-interrupted.test.mjs: what `odin run` does when the newest session ended
// before its step was done (src/run-interrupted.ts, run-decision.ts). The rules behind
// every case: no second session starts over the work of the first until the developer
// chose that, once; nothing is asked when nothing is lost; and what cannot be read is
// broken, never "nothing to resume". The real `claude` is never called.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { provenanceFor } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { isCutOff, logAt } from "../src/run-fleet.ts";
import { readRepo } from "../src/status-git.ts";
import { fakeClaude, result, text, tool } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	intentText,
	S1,
	S2,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { approvalOf, forgetAnswers } from "./helpers/said-yes.mjs";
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
/** Its label when the session cannot be resumed. */
const ANEW_ONLY = "1. Start the step anew";
const NOT_NOW = "2. Not now";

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
	{ during = [], isBare = false, dir = w.dir, cwd = w.main, wait } = {},
) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(90_000);
	const outcome = runFeature(isBare ? args : [`--worktree=${dir}`, ...args], {
		cwd,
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
	const [called, stop] = dies(w, 1, WRITES).during;
	const half = () => put(w.dir, "src/half.mjs", "export const half = 1;\n");
	return run(w, [], { during: [called, half, stop] });
};

/** The developer picks `label` in the window for the question of `stop`, and the window
    gives it to odin run. A label that is not Odin's is shown as the first option. */
const pick = (w, { envelope }, label, cwd = w.main) => {
	const { id, asked } = envelope.data;
	const { questions } = JSON.parse(asked);
	const [{ options }] = questions;
	if (!options.some((option) => option.label === label))
		options[0].label = label;
	answerInWindow(cwd, questions, label);
	const kept = run(w, [`--answer-to=${id}`, `--answer=${label}`], {
		isBare: true,
		cwd,
	});
	expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
	return kept;
};

/** What the cycle hook keeps when the developer picks `labels`, one per question, in the
    window at `cwd`. */
const answerInWindow = (cwd, questions, ...labels) => {
	const event = {
		hook_event_name: "PostToolUse",
		tool_name: "AskUserQuestion",
		tool_use_id: "toolu_window",
		session_id: "window",
		cwd,
		tool_input: { questions },
		tool_response: {
			answers: Object.fromEntries(
				questions.map(({ question }, at) => [question, labels[at]]),
			),
		},
	};
	const { status } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
	});
	expect(status).toBe(0);
};

const APPROVAL = {
	question: "Approve the contract alpha/intent?",
	header: "Contract",
	multiSelect: false,
	options: [{ label: "Approve" }, { label: "Change" }],
};
/** The question that Odin prints for the approval of the intent. */
const approvalIn = (w) =>
	approvalOf(`${w.main}/.odin/artifacts/features/alpha/intent.md`);
/** The human answer that would prove an approval (or `kind`) of `feature` recorded from
    `dir`. */
const proofIn = (w, dir, feature = "alpha", kind = "approve") => {
	const artifact = `${w.main}/.odin/artifacts/features/${feature}/intent.md`;
	return provenanceFor(artifact, dir, { kind }).provenance;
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
const answerFile = (dir) =>
	`${git(dir, "rev-parse", "--absolute-git-dir").trim()}/odin/last-answer.json`;
const logFile = (w) => join(runFolder(w), "steps.jsonl");

/** Logs that an odin command ran after the newest session. */
const passedBy = (w) =>
	appendFileSync(
		logFile(w),
		`${JSON.stringify({ event: "command", next: "odin preflight", outcome: "failed" })}\n`,
	);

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
			// What works in a terminal without a Claude window, and what does not.
			expect(stop.envelope.summary).toContain(
				`To resume it: odin run --answer-to=${short}.1 --answer="go on".`,
			);
			expect(stop.envelope.summary).toMatch(
				/start the step anew.* only from a Claude window/,
			);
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
			// It did not reach Claude: the choice is used up, so that another can be made.
			const lost = run(w, [], {
				during: [() => w.claude.called(2), () => w.claude.stop({ lines: [] })],
			});
			expect(lost.exitCode).toBe(2);
			const retry = run(w);
			expectAsks(retry);
			expect(retry.envelope.data.id).not.toBe(id);
			expect(labelsOf(retry)).toEqual([RESUME, ANEW]);
			expect(questionOf(retry)).toMatch(
				/the last try to resume it did not reach Claude/,
			);
			pick(w, retry, RESUME);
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
			expect(again.envelope.data.id).not.toBe(retry.envelope.data.id);
			expect(w.claude.calls()).toHaveLength(3);
			const started = readFileSync(logFile(w), "utf-8")
				.split("\n")
				.filter((line) => line.includes('"event":"starting"'))
				.map((line) => JSON.parse(line).turn);
			expect(started).toEqual([1, 2, 3]);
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
		"a resume that never reaches Claude is no loop: the next run asks again, and anew can be chosen",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const first = run(w);
			pick(w, first, RESUME);
			run(w, [], {
				during: [() => w.claude.called(2), () => w.claude.stop({ lines: [] })],
			});
			const second = run(w);
			expectAsks(second);
			expect(second.envelope.data.id).not.toBe(first.envelope.data.id);
			expect(w.claude.calls()).toHaveLength(2);
			pick(w, second, ANEW);
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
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
				const kept = pick(w, stop, label);
				expect(kept.text).toMatch(/^NO CHOICE: .*is still open/);
				expect(kept.text).not.toMatch(/which does it/);
				expect(run(w, ["--questions"], { isBare: true }).text).not.toMatch(
					/answered already/,
				);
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
			// A night leaves it alone from here on, until they start it again.
			const { commonDir } = readRepo(w.dir);
			const isLeftSo = () => isCutOff(logAt({ commonDir, root: w.dir }, w.dir));
			expect(isLeftSo()).toBe(true);
			const stop = run(w);
			expectAsks(stop);
			expect(isLeftSo()).toBe(false);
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
			expect(labelsOf(stop)).toEqual([ANEW_ONLY, NOT_NOW]);
			expect(pick(w, stop, "2. Not now").text).toMatch(/^NO CHOICE: /);
			expectAsks(run(w));
			pick(w, stop, ANEW_ONLY);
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
			put(dirname(answerFile(w.dir)), "last-answer.json", "{");
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/last-answer\.json: not JSON/);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["the main checkout", "main"],
		["its own worktree", "dir"],
	])(
		"after the choice, given in %s, an earlier Approve is no proof any more",
		(_, where) => {
			const w = twoFeatures();
			interrupted(w);
			const stop = run(w);
			const at = w[where];
			const own = approvalIn(w);
			answerInWindow(at, [own], "1. Approve");
			const { id, asked } = stop.envelope.data;
			const [decision] = JSON.parse(asked).questions;
			answerInWindow(at, [own, decision], "2. Request changes", RESUME);
			const kept = run(w, [`--answer-to=${id}`, `--answer=${RESUME}`], {
				isBare: true,
				cwd: at,
			});
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			for (const dir of [w.main, w.dir]) expect(proofIn(w, dir)).toBe(null);
			run(w, [], ends(w, 2));
			expect(w.claude.calls()[1].turn).toBe("--resume");
		},
		TIMEOUT,
	);

	it(
		"the choice alone proves no approval and no acceptance, also before it is given to odin run",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const { asked } = run(w).envelope.data;
			for (const dir of [w.main, w.dir]) {
				const { questions } = JSON.parse(asked);
				for (const [at, label] of [
					RESUME,
					ANEW,
					ANEW_ONLY,
					NOT_NOW,
				].entries()) {
					const options = [{ label }, { label: `${at}. Other` }];
					answerInWindow(dir, [{ ...questions[0], options }], label);
					expect(proofIn(w, dir), label).toBe(null);
					expect(proofIn(w, dir, "alpha", "accept"), label).toBe(null);
				}
				// Nor beside a question that was left without an answer.
				const own = approvalIn(w);
				answerInWindow(dir, [own, ...questions], null, RESUME);
				expect(proofIn(w, dir)).toBe(null);
				// An approval in the same panel is the developer's own.
				answerInWindow(dir, [own, ...questions], "1. Approve", RESUME);
				expect(proofIn(w, dir)?.questions[0].answer).toBe("1. Approve");
				forgetAnswers(dir);
			}
		},
		TIMEOUT,
	);

	it(
		"an answer that a session got does not come back to the window when a choice is kept",
		() => {
			const w = twoFeatures();
			// The same feature in `other`, on the branch of its slice s2: a session there was
			// interrupted.
			git(w.other, "switch", "-q", "-c", "feat/s2");
			const s2 = { contracts: ["s2-v1"], buildBranch: "feat/s2" };
			approved(w.main, S2, sliceText(s2), ["s2-v1"]);
			const turn = { id: "4f1c2b7e-0000-4000-8000-000000000000", turn: 1 };
			const next = `/odin:implement ${w.main}/${S1}`;
			const start = { label: "alpha s1", stage: "implement", next, key: "k" };
			const lines = [
				{ event: "starting", ...turn, since: 1, ...start, answer: null },
				{ event: "ended", ...turn, outcome: "exit 1", acted: true },
			];
			put(
				runFolder(w, w.other),
				"steps.jsonl",
				lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
			);
			// The session of s1 asks; its answer is no longer the window's latest when given.
			const words = `ODIN-QUESTION ${JSON.stringify({ questions: [APPROVAL] })}`;
			const { envelope } = run(w, [], {
				during: [() => w.claude.called(1), () => w.claude.end(words)],
			});
			const list = run(w, ["--questions"], { isBare: true });
			const open = list.envelope.data.questions.find(
				({ stage }) => stage === "interrupted",
			);
			expect(open, JSON.stringify(list.envelope)).toBeDefined();
			answerInWindow(w.main, [APPROVAL], "Approve");
			answerInWindow(w.main, JSON.parse(open.asked).questions, ANEW_ONLY);
			run(w, [`--answer-to=${envelope.data.id}`, "--answer=Approve"], {
				...ends(w, 2),
				isBare: true,
			});
			const kept = run(w, [`--answer-to=${open.id}`, `--answer=${ANEW_ONLY}`], {
				isBare: true,
			});
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			expect(existsSync(answerFile(w.main))).toBe(false);
			expect(proofIn(w, w.main, "gamma")).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"a command that ran after it changes nothing while the same step is next",
		() => {
			const w = twoFeatures();
			interrupted(w);
			passedBy(w);
			const stop = run(w);
			expectAsks(stop);
			// Where the next step cannot be told, nothing is sent.
			const [, name] = /--answer-to=(\w{8}\.1) /.exec(stop.envelope.summary);
			const slice = readFileSync(`${w.main}/${S1}`, "utf-8");
			const two = ["parse-v1", "other"];
			approved(w.main, S1, sliceText({ contracts: two }), two);
			for (const args of [
				["--answer=x"],
				[`--answer-to=${name}`, "--answer=go on"],
			]) {
				const lost = run(w, args, { isBare: true, cwd: w.dir });
				expect(lost.exitCode).toBe(2);
				expect(lost.envelope.summary).toMatch(
					/^odin next: .*nothing was sent$/,
				);
			}
			approved(w.main, S1, slice, ["parse-v1"]);
			// The command that the stop names works there too, as a bare answer says.
			const bare = run(w, ["--answer=x"], { isBare: true, cwd: w.dir });
			expect(bare.envelope.summary).toMatch(/only to tell that session/);
			const [, to] = /--answer-to=(\w{8}\.1) /.exec(stop.envelope.summary);
			run(w, [`--answer-to=${to}`, "--answer=go on"], {
				...ends(w, 2),
				isBare: true,
			});
			expect(w.claude.calls()[1].turn).toBe("--resume");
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

// Before odin run got such an answer nothing says which text it is about, so it proves
// nothing yet (odin-run-consent.test.mjs).
describe("the other decisions of odin run prove what they are about, once they are given to it", () => {
	it(
		"an approval picked in the main checkout, before any session ran in the worktree",
		() => {
			const w = twoFeatures();
			put(w.main, S1, sliceText({ ids: ["B1"] }));
			const stop = run(w);
			const { state, asked } = stop.envelope.data;
			expect(state).toBe("re-approve");
			const proofOfSlice = () =>
				provenanceFor(`${w.main}/${S1}`, w.main).provenance;
			answerInWindow(w.main, JSON.parse(asked).questions, "1. Approve");
			expect(proofOfSlice()).toBe(null);
			pick(w, stop, "1. Approve");
			expect(proofOfSlice()?.questions[0].answer).toBe("1. Approve");
			// The question named the slice only, so the yes is to no other file.
			expect(proofIn(w, w.main)).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an approval of the second feature on one branch",
		() => {
			const w = twoFeatures();
			const beta = ".odin/artifacts/features/beta/intent.md";
			put(w.main, beta, intentText({ branch: "feat/s1" }));
			const { envelope } = run(w, ["--feature", "beta"]);
			expect(envelope.data, JSON.stringify(envelope)).toMatchObject({
				stopped: "person",
				id: expect.stringMatching(/\.d$/),
			});
			const { id, asked } = envelope.data;
			answerInWindow(w.main, JSON.parse(asked).questions, "1. Approve");
			expect(proofIn(w, w.main, "beta")).toBe(null);
			const give = [`--answer-to=${id}`, "--answer=1. Approve"];
			const kept = run(w, [...give, "--feature", "beta"], { isBare: true });
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			expect(proofIn(w, w.main, "beta")?.questions[0].answer).toBe(
				"1. Approve",
			);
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
			// Those are asked about once, before any session (odin-run-uncommitted.test.mjs).
			const stop = run(w);
			expect(stop.envelope.data.state).toBe("uncommitted");
			pick(w, stop, "1. Go on over this work");
			run(w, [], dies(w, 1, text("I will read the spec.")));
			run(w, [], ends(w, 2));
			const [one, two] = w.claude.calls();
			expect(two.turn).toBe("--session-id");
			expect(two.id).not.toBe(one.id);
			// One that ended well and recorded nothing is no interruption.
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
			// Nor can anything be said to it once a command ran, though its step is next.
			passedBy(w);
			const bare = run(w, ["--answer=x"], { isBare: true, cwd: w.dir });
			expect(bare.envelope.summary).toMatch(/run odin run to go on$/);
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
		"the session was of other work, though its skill call reads the same",
		() => {
			const w = twoFeatures();
			interrupted(w);
			const log = readFileSync(logFile(w), "utf-8");
			writeFileSync(logFile(w), log.replaceAll('"alpha s1"', '"beta s1"'));
			run(w, [], ends(w, 2));
			expect(w.claude.calls()[1].turn).toBe("--session-id");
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
			// Its step is done, so nothing can be said to it any more.
			const bare = run(w, ["--answer=x"], { isBare: true, cwd: w.dir });
			expect(bare.exitCode).toBe(2);
			expect(bare.envelope.summary).toMatch(/run odin run to go on$/);
			const [{ id }] = w.claude.calls();
			const to = `--answer-to=${id.slice(0, 8)}.1`;
			const late = run(w, [to, "--answer=go on"], { isBare: true });
			expect(late.exitCode).toBe(2);
			expect(late.envelope.summary).toMatch(
				/asked nothing, and the run went on after it; nothing was sent/,
			);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
