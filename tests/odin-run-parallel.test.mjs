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
import { availableParallelism, hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { provenanceFor } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { isLockHeld, takeLock } from "../src/preserve-lock.ts";
import { Queue } from "../src/queue-slots.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { adviceFrom } from "../src/run-advice.ts";
import { decisionOf } from "../src/run-decision.ts";
import {
	focusedWorkers,
	heavyCall,
	heavyWorkers,
	loadEnv,
	withWorkers,
} from "../src/run-load.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import { item, mapOf, putMap } from "./helpers/maps.mjs";
import {
	commit,
	intentText,
	S1,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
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

class Cut extends Error {}

/** `odin run ...args` from `dir` (the main checkout): exit code, envelope, lines. With
    `isCut` the run ends after the last of `during` as a kill would. */
const run = (
	w,
	args = [],
	{ dir = w.main, during = [], isCut = false } = {},
) => {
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
			const act = left.shift();
			if (act === undefined && isCut) throw new Cut();
			act?.();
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

/** What the cycle hook keeps when the developer picks `labels` (one per question, in
    order) in the window at `cwd`. */
const answerInWindow = (cwd, asked, ...labels) => {
	const { questions } = JSON.parse(asked);
	const answers = Object.fromEntries(
		labels.map((label, at) => [questions[at].question, label]),
	);
	const event = {
		hook_event_name: "PostToolUse",
		tool_name: "AskUserQuestion",
		tool_use_id: "toolu_window",
		session_id: "window",
		cwd,
		tool_input: { questions },
		tool_response: { answers },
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

/** `asked` as a window that translates it shows it: the words after the numbers. */
const translated = (asked, words) => {
	const { questions } = JSON.parse(asked);
	const [first] = questions;
	const options = first.options.map((option, at) => ({
		...option,
		label: words[at],
	}));
	return JSON.stringify({ questions: [{ ...first, options }] });
};

/** `asked` with `before` put in front of its question in the same panel. */
const besides = (asked, before) => {
	const { questions } = JSON.parse(asked);
	return JSON.stringify({ questions: [before, ...questions] });
};

const GAMES = {
	question: "Which games?",
	header: "Games",
	multiSelect: false,
	options: [{ label: "Recent" }, { label: "Old" }],
};

const runFolder = (w, dir) =>
	join(commonDirOf(w.main), "odin", "run", cycleShardId(dir));

/** Says that an odin run works in `dir` since `at`: with a time before this process
    started, its pid was reused, as after a restart of the computer. */
const followed = (w, dir, at = new Date()) => {
	const lock = join(runFolder(w, dir), "lock");
	mkdirSync(lock, { recursive: true });
	writeFileSync(
		join(lock, "owner.json"),
		JSON.stringify({ pid: process.pid, host: hostname(), started_at: at }),
	);
};
const LONG_AGO = new Date("2001-01-01T00:00:00Z");

const maxFeaturesIs = (w, max_features) =>
	put(
		w.main,
		".odin/config.json",
		JSON.stringify({ version: 1, run: { max_features } }),
	);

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
				options: [
					{ label: "1. Accept" },
					{ label: "2. Review it first" },
					{ label: "3. Request changes" },
				],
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

			answerInWindow(w.main, asked, "1. Accept");
			const wrong = run(w, [
				`--answer-to=${id}`,
				"--answer=3. Request changes",
			]);
			expect(wrong.envelope.summary).toMatch(/picked "1. Accept"/);
			const kept = run(w, [`--answer-to=${id}`, "--answer=1. Accept"]);
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			expect(kept.text).toMatch(/^KEPT: alpha s1: .*1\. Accept/);
			expect(answerOf(w.dir)).toMatchObject({
				decision: { id, grants: "accept", feature: "alpha" },
			});
			expect(answerOf(w.main)).toBe(null);
			expect(answerOf(w.other)).toBe(null);
			expect(run(w, ["--questions"]).text).toContain(
				"answered already: 1. Accept",
			);

			// Accepted from the window: the record has the human proof of that answer.
			const accepted = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.main);
			expect(accepted.decision).toBe("recorded");
			expect(accepted.record.provenance?.questions[0]).toMatchObject({
				header: id,
				answer: "1. Accept",
			});
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a kept no, or a newer answer that is not kept yet, refuses the acceptance, also beside another feature",
		() => {
			const w = twoFeatures();
			const { envelope } = builtToAccept(w);
			const { id, asked } = envelope.data;
			answerInWindow(w.main, asked, "3. Request changes");
			run(w, [`--answer-to=${id}`, "--answer=3. Request changes"]);
			const refused = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.dir);
			expect(refused).toMatchObject({
				decision: "refused",
				reason: expect.stringContaining('"3. Request changes"'),
			});

			// A second feature's run changes nothing of that.
			put(
				runFolder(w, w.other),
				"steps.jsonl",
				`${JSON.stringify({ event: "command", label: "beta s1", next: "x", outcome: "ok" })}\n`,
			);
			answerInWindow(w.main, asked, "1. Accept");
			const fromWindow = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.main);
			expect(fromWindow).toMatchObject({
				decision: "refused",
				reason: expect.stringContaining(`--answer-to=${id}`),
			});
		},
		TIMEOUT,
	);

	it(
		"only Odin's own label grants: a translated or renumbered one is kept as seen and grants nothing",
		() => {
			const w = twoFeatures();
			const { envelope } = builtToAccept(w);
			const { id, asked } = envelope.data;
			const keep = (picked, given, labels) => {
				answerInWindow(w.main, translated(asked, labels), picked);
				return run(w, [`--answer-to=${id}`, `--answer=${given}`]);
			};
			const proof = () =>
				provenanceFor(`${w.main}/${S1}`, w.main, { kind: "accept" }).provenance;
			const grantsNothing = (picked, given, labels) => {
				const kept = keep(picked, given, labels);
				expect(kept.exitCode, kept.envelope.summary).toBe(0);
				expect(answerOf(w.dir)).toMatchObject({
					questions: [{ header: id, answer: picked }],
					decision: { id, grants: null },
				});
				expect(proof()).toBe(null);
			};

			// Changes picked, "Accept" given.
			const words = ["1. Aceitar", "2. Rever primeiro", "3. Pedir alteracoes"];
			grantsNothing("3. Pedir alteracoes", "Accept", words);
			// Its own number, the words of another option.
			const swapped = ["1. Pedir alteracoes", "2. Rever", "3. Aceitar"];
			grantsNothing("1. Pedir alteracoes", "1. Accept", swapped);
			// The right number, translated words.
			grantsNothing("1. Aceitar", "1. Accept", words);
			// No number.
			grantsNothing("Aceitar", "Accept", ["Aceitar", "Rever", "Pedir"]);
			expect(run(w, ["--questions"]).text).toContain(
				"   1. Accept: The result is right as it is",
			);

			// Odin's labels as they are, with the question and descriptions translated.
			const own = ["1. Accept", "2. Review it first", "3. Request changes"];
			const { questions } = JSON.parse(translated(asked, own));
			const shown = JSON.stringify({
				questions: [
					{
						...questions[0],
						question: "alpha s1: aceita o resultado?",
						options: questions[0].options.map((option) => ({
							...option,
							description: "em portugues",
						})),
					},
				],
			});
			answerInWindow(w.main, shown, "1. Accept");
			expect(run(w, [`--answer-to=${id}`, "--answer=1. Accept"]).exitCode).toBe(
				0,
			);
			expect(answerOf(w.dir)).toMatchObject({
				questions: [{ answer: "1. Accept" }],
				decision: { grants: "accept" },
			});
			const accepted = recordAcceptance(`${w.main}/${S1}`, "feat/s1", w.main);
			expect(accepted.record.provenance?.questions[0].answer).toBe("1. Accept");
		},
		TIMEOUT,
	);

	it(
		"the answer is found by its header beside another question, and two decisions in one panel are refused with nothing lost",
		() => {
			const w = twoFeatures();
			const { envelope } = builtToAccept(w);
			const { id, asked } = envelope.data;
			answerInWindow(w.main, besides(asked, GAMES), "Old", "1. Accept");
			expect(run(w, [`--answer-to=${id}`, "--answer=1. Accept"]).exitCode).toBe(
				0,
			);
			expect(answerOf(w.dir)).toMatchObject({
				questions: [{ header: id, answer: "1. Accept" }],
				decision: { grants: "accept" },
			});

			const other = { ...JSON.parse(asked).questions[0], header: "0badc0de.d" };
			other.question = `beta s1: ${other.question}`;
			answerInWindow(
				w.main,
				besides(asked, other),
				"3. Request changes",
				"1. Accept",
			);
			const twice = run(w, [`--answer-to=${id}`, "--answer=1. Accept"]);
			expect(twice.exitCode).toBe(2);
			expect(twice.envelope.summary).toMatch(
				/^one panel answered 2 decisions \(0badc0de\.d, [0-9a-f]{8}\.d\)/,
			);
			expect(answerOf(w.main)?.questions).toHaveLength(2);
		},
		TIMEOUT,
	);

	it("an id names the worktree and its commit", () => {
		const w = twoFeatures();
		const plan = {
			kind: "person",
			state: "continue-or-accept",
			label: "alpha s1",
			next: "odin accept s1",
			decision: "odin next cannot tell",
			feature: "alpha",
			slice_file: null,
			decisionNotes: [],
		};
		const here = decisionOf(w.main, plan).id;
		expect(decisionOf(w.main, plan).id).toBe(here);
		expect(decisionOf(w.other, plan).id).not.toBe(here);
		commit(w.main, "notes.md", "more\n", "later");
		expect(decisionOf(w.main, plan).id).not.toBe(here);
	});

	it("a kept approval of one feature proves none of another", () => {
		const w = twoFeatures();
		put(
			runFolder(w, w.other),
			"steps.jsonl",
			`${JSON.stringify({ event: "command", label: "beta s1", next: "x", outcome: "ok" })}\n`,
		);
		const slice = `${w.main}/${S1}`;
		const text = readFileSync(slice, "utf-8");
		const about = (feature) => ({
			at: new Date().toISOString(),
			session_id: "window",
			worktree: w.other,
			questions: [
				{
					question_sha256: "a".repeat(64),
					header: "abcdef01.d",
					answer: "1. Approve",
				},
			],
			decision: {
				id: "abcdef01.d",
				state: "approve",
				feature,
				file: null,
				grants: "approve",
				contracts: { [slice]: text },
			},
		});
		const keep = (feature) =>
			put(
				gitDirOf(w.other),
				"odin/last-answer.json",
				JSON.stringify(about(feature)),
			);
		keep("beta");
		expect(provenanceFor(slice, w.main).provenance).toBe(null);
		keep("alpha");
		expect(provenanceFor(slice, w.main).provenance).not.toBe(null);
	});

	it(
		"an approval picked in the main checkout is proven before any step was logged in the worktree",
		() => {
			const w = twoFeatures();
			put(w.main, S1, sliceText({ ids: ["B1"] }));
			const { envelope } = run(w, [`--worktree=${w.dir}`]);
			const { id, asked, state } = envelope.data;
			expect(state).toBe("re-approve");
			expect(existsSync(join(runFolder(w, w.dir), "steps.jsonl"))).toBe(false);
			const proof = (feature = "alpha") =>
				provenanceFor(
					`${w.main}/${S1.replace("/alpha/", `/${feature}/`)}`,
					w.main,
				).provenance;
			const keep = (label) => {
				answerInWindow(w.main, asked, label);
				const kept = run(w, [`--answer-to=${id}`, `--answer=${label}`]);
				expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			};

			keep("2. Request changes");
			expect(proof()).toBe(null);
			keep("1. Approve");
			expect(proof()?.questions[0]).toMatchObject({
				header: id,
				answer: "1. Approve",
			});
			expect(proof("beta")).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"with two features on one branch and no step logged, --questions says that it cannot tell which one",
		() => {
			const w = twoFeatures();
			const beta = ".odin/artifacts/features/beta/intent.md";
			put(w.main, beta, intentText({ branch: "feat/s1" }));
			const stop = run(w, [`--worktree=${w.dir}`, "--feature", "beta"]);
			expect(stop.envelope.data.id).toMatch(/\.d$/);
			expect(existsSync(join(runFolder(w, w.dir), "steps.jsonl"))).toBe(false);
			const { exitCode, envelope } = run(w, ["--questions"]);
			expect(exitCode, JSON.stringify(envelope)).toBe(2);
			expect(envelope.diagnostics.join("\n")).toMatch(
				/^linked: cannot tell which feature may owe a decision \(.*2 features name branch feat\/s1: alpha, beta\).*--feature <slug>/m,
			);
		},
		TIMEOUT,
	);

	it(
		"with two features on one branch, --feature finds the decision of the one it names",
		() => {
			const w = twoFeatures();
			const beta = ".odin/artifacts/features/beta/intent.md";
			put(w.main, beta, intentText({ branch: "feat/s1" }));
			const stop = run(w, [`--worktree=${w.dir}`, "--feature", "beta"]);
			const { id, asked } = stop.envelope.data;
			expect(id, JSON.stringify(stop.envelope)).toMatch(/\.d$/);
			expect(stop.text).toContain(
				`Answer with odin run --answer-to=${id} --answer="<text>" --feature beta`,
			);
			const give = (to, feature) =>
				run(w, [
					`--answer-to=${to}`,
					"--answer=1. Approve",
					"--feature",
					feature,
				]);

			// Not heard by the hook, another feature, another id: nothing is kept.
			expect(give(id, "beta").envelope.summary).toMatch(/is not to/);
			answerInWindow(w.main, asked, "1. Approve");
			for (const [to, feature] of [
				[id, "alpha"],
				["0badc0de.d", "beta"],
			])
				expect(give(to, feature).envelope.summary).toMatch(
					/^no decision has the id/,
				);
			expect(answerOf(w.dir)).toBe(null);

			const kept = give(id, "beta");
			expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
			expect(kept.envelope.next).toBe(
				`odin run --worktree="${w.dir}" --feature beta`,
			);
			expect(answerOf(w.dir)).toMatchObject({
				questions: [{ header: id, answer: "1. Approve" }],
				decision: { id, feature: "beta", grants: "approve" },
			});

			// A label that is not Odin's own is kept and grants nothing.
			const words = ["1. Aprovar", "2. Pedir alteracoes"];
			answerInWindow(w.main, translated(asked, words), "1. Aprovar");
			expect(give(id, "beta").exitCode).toBe(0);
			expect(answerOf(w.dir)?.decision.grants).toBe(null);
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
			maxFeaturesIs(w, 1);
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
		"a session that goes on alone counts; a lock whose pid was reused counts nowhere",
		() => {
			const w = twoFeatures();
			maxFeaturesIs(w, 1);
			expect(() =>
				run(w, [`--worktree=${w.dir}`], {
					during: [() => w.claude.called(1)],
					isCut: true,
				}),
			).toThrow(Cut);
			const refused = run(w, [`--worktree=${w.other}`]);
			expect(refused.envelope.summary).toMatch(
				/^1 feature runs already: alpha s1;/,
			);
			w.claude.end();

			// After a restart: the old lock's pid belongs to another process by now.
			const again = twoFeatures();
			const { envelope } = builtToAccept(again);
			followed(again, again.dir, LONG_AGO);
			followed(again, again.other, LONG_AGO);
			maxFeaturesIs(again, 1);
			expect(
				isLockHeld({ root: runFolder(again, again.dir) }, new Date()),
			).toBe(false);
			expect(run(again, ["--questions"]).envelope.data.questions).toMatchObject(
				[{ kind: "decision", id: envelope.data.id }],
			);
			const taken = takeLock(
				{ root: runFolder(again, again.dir) },
				new Date(),
				"odin",
			);
			expect(taken.diagnostics).toEqual([
				`odin: cleared a stale lock of pid ${process.pid}`,
			]);
			taken.release();
			// The run there takes it over, and the one in `other` does not count.
			followed(again, again.dir, LONG_AGO);
			const resumed = run(again, [`--worktree=${again.dir}`]);
			expect(resumed.exitCode, JSON.stringify(resumed.envelope)).toBe(1);
			expect(resumed.envelope.data).toMatchObject({ id: envelope.data.id });
			expect(again.claude.calls()).toHaveLength(1);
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
					sleep(8000);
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
	it("a focused test gets at most 4 workers, the computer less 2 shared by the setting", () => {
		expect(focusedWorkers(12, 1)).toBe(4);
		expect(focusedWorkers(12, 2)).toBe(4);
		expect(focusedWorkers(12, 4)).toBe(2);
		expect(focusedWorkers(6, 4)).toBe(1);
		expect(focusedWorkers(8, 3)).toBe(2);
		expect(focusedWorkers(2, 1)).toBe(1);
	});

	it("a heavy run gets the computer less 2 and less a focused test of each other run, at least 2", () => {
		expect(heavyWorkers(12, { others: 0, each: 4 })).toBe(10);
		expect(heavyWorkers(12, { others: 1, each: 4 })).toBe(6);
		expect(heavyWorkers(12, { others: 3, each: 2 })).toBe(4);
		expect(heavyWorkers(12, { others: 5, each: 2 })).toBe(2);
		expect(heavyWorkers(2, { others: 0, each: 1 })).toBe(1);
	});

	it("two heavy runs at once share it", () => {
		expect(heavyWorkers(12, { others: 0, each: 4, slots: 2 })).toBe(5);
		expect(heavyWorkers(12, { others: 1, each: 4, slots: 2 })).toBe(3);
	});

	it("Stryker and mutmut get their own option, unless it is given", () => {
		expect(withWorkers(["npx", "stryker", "run"], 4)).toEqual([
			"npx",
			"stryker",
			"run",
			"--concurrency",
			"4",
		]);
		expect(withWorkers(["pnpm", "stryker", "run", "-c", "1"], 4)).toEqual([
			"pnpm",
			"stryker",
			"run",
			"-c",
			"1",
		]);
		expect(withWorkers(["python", "-m", "mutmut", "run", "x*"], 3)).toEqual([
			"python",
			"-m",
			"mutmut",
			"run",
			"--max-children",
			"3",
			"x*",
		]);
		expect(withWorkers(["mutmut", "run", "--max-children=1"], 3)).toEqual([
			"mutmut",
			"run",
			"--max-children=1",
		]);
		for (const command of [
			["mutmut", "results"],
			["pnpm", "test"],
			["node", "stryker.mjs", "run"],
		])
			expect(withWorkers(command, 3)).toEqual(command);
	});

	it("odin queue limits them inside a run of odin only, by the runs that go on", () => {
		const w = twoFeatures();
		const command = ["npx", "stryker", "run"];
		const at = { cwd: w.dir, cores: 12 };
		const env = { ODIN_RUN: "1" };
		const called = (place, vars = env) =>
			heavyCall({ command, env: vars }, place).command;
		expect(called(at, {})).toEqual(command);
		expect(called(at)).toEqual([...command, "--concurrency", "10"]);
		followed(w, w.other);
		expect(called(at)).toEqual([...command, "--concurrency", "6"]);
		expect(called({ cwd: w.root, cores: 12 })).toEqual(command);
	});

	/** The workers that Vitest and pytest are given in `odin queue -- ...command`, in a
	    session of odin's on 12 cores, with `vars` set since it started. */
	const queued = (w, command, vars = {}) => {
		const load = loadEnv({}, { root: w.dir, features: 2, cores: 12 });
		expect(load.VITEST_MAX_WORKERS).toBe("4");
		const { env } = heavyCall(
			{ command, env: { ODIN_RUN: "1", ...load, ...vars } },
			{ cwd: w.dir, cores: 12 },
		);
		return [env.VITEST_MAX_WORKERS, env.PYTEST_XDIST_AUTO_NUM_WORKERS];
	};
	const scripts = (w, all) =>
		put(w.dir, "package.json", JSON.stringify({ scripts: all }));

	it("one queued run of Vitest or pytest gets the share of a heavy run", () => {
		const w = twoFeatures();
		scripts(w, { test: "vitest run" });
		for (const command of [
			["pnpm", "vitest", "run"],
			["pnpm", "test"],
			["npm", "run", "test"],
			["C:\\Program Files\\nodejs\\npm.cmd", "run", "test"],
			["node", "node_modules/vitest/vitest.mjs", "run"],
			["uv", "run", "pytest", "-m", "not slow"],
			["python", "-m", "pytest"],
		])
			expect(queued(w, command), command.join(" ")).toEqual(["10", "10"]);
		followed(w, w.other);
		expect(queued(w, ["pnpm", "test"])).toEqual(["6", "6"]);
	});

	it("a command that may start several, or that odin cannot tell, gets 2 for each", () => {
		const w = twoFeatures();
		scripts(w, {
			test: "pnpm -r exec vitest run",
			both: "vitest run a & vitest run b & wait",
			"test:vitest": "node all.mjs",
		});
		for (const command of [
			["pnpm", "test"],
			["pnpm", "both"],
			["pnpm", "test:vitest"],
			["pnpm", "-r", "exec", "vitest", "run"],
			["pnpm", "-F", "./packages/*", "exec", "vitest", "run"],
			["yarn", "workspaces", "foreach", "-Apt", "run", "vitest", "run"],
			["bash", "-c", "vitest run a & vitest run b & wait"],
			["npx", "turbo", "vitest"],
			["pnpm", "build"],
			["node", "all.mjs"],
		])
			expect(queued(w, command), command.join(" ")).toEqual(["2", "2"]);
	});

	it("Stryker and mutmut get one test worker in each of their own, also by a script", () => {
		const w = twoFeatures();
		scripts(w, { mutate: "stryker run vitest.stryker.mjs" });
		for (const command of [
			["npx", "stryker", "run"],
			["mutmut", "run"],
			["pnpm", "mutate"],
			["npm", "run", "mutate"],
		])
			expect(queued(w, command), command.join(" ")).toEqual([undefined, "1"]);
	});

	it("a queue inside a queue raises nothing, and still takes away", () => {
		const w = twoFeatures();
		const load = loadEnv({}, { root: w.dir, features: 2, cores: 12 });
		const at = { cwd: w.dir, cores: 12 };
		const outer = heavyCall(
			{ command: ["node", "all.mjs"], env: { ODIN_RUN: "1", ...load } },
			at,
		);
		const inner = (...command) =>
			heavyCall({ command, env: outer.env }, { ...at, isInner: true }).env
				.VITEST_MAX_WORKERS;
		expect(inner("pnpm", "vitest", "run")).toBe("2");
		expect(inner("npx", "stryker", "run")).toBe(undefined);
	});

	it("a broken config is said, and keeps the small limit", () => {
		const w = twoFeatures();
		const load = loadEnv({}, { root: w.dir, features: 2, cores: 12 });
		put(w.main, ".odin/config.json", "{ broken");
		const { env, problem } = heavyCall(
			{ command: ["vitest", "run"], env: { ODIN_RUN: "1", ...load } },
			{ cwd: w.dir, cores: 12 },
		);
		expect(env.VITEST_MAX_WORKERS).toBe("2");
		expect(problem).toContain("config.json");
	});

	it("a value that somebody set since the session started is theirs", () => {
		const w = twoFeatures();
		const vitest = ["pnpm", "vitest", "run"];
		expect(queued(w, vitest, { VITEST_MAX_WORKERS: "1" })).toEqual(["1", "10"]);
		const outside = { VITEST_MAX_WORKERS: "2" };
		expect(
			heavyCall({ command: vitest, env: outside }, { cwd: w.dir, cores: 12 }),
		).toEqual({ command: vitest, env: outside });
	});

	it("tests that must run one after the other do, wherever that is said", () => {
		const w = twoFeatures();
		const vitest = ["pnpm", "vitest", "run"];
		put(w.dir, "jest.config.js", "module.exports = { maxWorkers: 2 };\n");
		for (const option of ["--no-file-parallelism", "--maxWorkers=1", "bench"])
			expect(queued(w, [...vitest, option]), option).toEqual([undefined, "10"]);
		const load = loadEnv({}, { root: w.dir, features: 2, cores: 12 });
		const env = { ODIN_RUN: "1", ...load };
		// Written by the session itself, after it was given its environment.
		put(
			w.dir,
			"vitest.shared.ts",
			"export default { test: { fileParallelism: false } };\n",
		);
		const call = heavyCall({ command: vitest, env }, { cwd: w.dir, cores: 12 });
		expect(call.env.VITEST_MAX_WORKERS).toBe(undefined);
		put(w.dir, "vitest.shared.ts", "export default {};\n");
		put(w.dir, "test/unit.config.ts", "export default { maxWorkers: 1 };\n");
		expect(loadEnv({}, { root: w.dir, features: 2 }).VITEST_MAX_WORKERS).toBe(
			undefined,
		);
	});

	it.each([
		["alone", 1],
		["beside a call that asked for 3 slots", 3],
	])(
		"odin queue hands that share to the command it runs, %s",
		(_name, slots) => {
			const w = twoFeatures();
			if (slots > 1) {
				const queue = new Queue({ root: join(w.root, "queue"), slots });
				const ticket = queue.join({ label: "other", folder: w.root });
				expect(queue.tryTake(ticket).held).not.toBe(null);
			}
			const runner = join(w.root, "vitest.mjs");
			writeFileSync(runner, "console.log(process.env.VITEST_MAX_WORKERS);\n");
			const cores = availableParallelism();
			const each = focusedWorkers(cores, 2);
			const res = spawnSync(
				process.execPath,
				[
					fileURLToPath(new URL("../bin/odin", import.meta.url)),
					...["queue", "--", process.execPath, runner],
				],
				{
					cwd: w.dir,
					encoding: "utf-8",
					env: {
						...process.env,
						ODIN_RUN: "1",
						ODIN_QUEUE_DIR: join(w.root, "queue"),
						...loadEnv({}, { root: w.dir, features: 4 }),
					},
				},
			);
			expect(res.stdout.trim()).toBe(
				String(heavyWorkers(cores, { others: 0, each, slots })),
			);
		},
		TIMEOUT,
	);

	it(
		"a session and odin's own steps get the limits and a lower priority",
		() => {
			const w = twoFeatures();
			const seen = join(w.root, "runner.jsonl");
			const runner = join(w.dir, "node_modules/vitest/vitest.mjs");
			writeFileSync(
				runner,
				`import { appendFileSync as note } from "node:fs";
import { getPriority } from "node:os";
note(${JSON.stringify(seen)}, JSON.stringify({ vitest: process.env.VITEST_MAX_WORKERS ?? null, pytest: process.env.PYTEST_XDIST_AUTO_NUM_WORKERS ?? null, priority: getPriority() }) + "\\n");
${readFileSync(runner, "utf-8")}`,
			);
			builtToAccept(w);
			const workers = String(focusedWorkers(availableParallelism(), 2));
			const [call] = w.claude.calls();
			expect(call.load).toEqual({ pytest: workers, vitest: workers });
			expect(call.priority).toBeGreaterThan(0);
			const runs = readFileSync(seen, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(runs.length).toBeGreaterThan(0);
			for (const one of runs)
				expect(one).toMatchObject({
					vitest: workers,
					pytest: workers,
					priority: expect.any(Number),
				});
			expect(Math.min(...runs.map(({ priority }) => priority))).toBeGreaterThan(
				0,
			);
			expect(process.env.VITEST_MAX_WORKERS).toBe(undefined);
		},
		TIMEOUT,
	);

	it(
		"Vitest's limit is left out only where its config or a package script sets workers",
		() => {
			const w = twoFeatures();
			const at = { root: w.dir, features: 2, cores: 12 };
			put(
				w.dir,
				"docs/testing.md",
				"We run vitest with --maxWorkers=1 at times.\n",
			);
			const pytest = {
				ODIN_RUN_WORKERS: "PYTEST_XDIST_AUTO_NUM_WORKERS=4",
				PYTEST_XDIST_AUTO_NUM_WORKERS: "4",
			};
			expect(loadEnv({}, at)).toEqual({
				ODIN_RUN_WORKERS:
					"PYTEST_XDIST_AUTO_NUM_WORKERS=4,VITEST_MAX_WORKERS=4",
				PYTEST_XDIST_AUTO_NUM_WORKERS: "4",
				VITEST_MAX_WORKERS: "4",
			});
			put(
				w.dir,
				"package.json",
				JSON.stringify({ scripts: { test: "vitest run --maxWorkers=1" } }),
			);
			expect(loadEnv({}, at)).toEqual(pytest);
			put(w.dir, "package.json", "{}\n");
			put(
				w.dir,
				"web/vitest.config.mjs",
				"export default { test: { fileParallelism: false } };\n",
			);
			expect(loadEnv({}, at)).toEqual(pytest);
			expect(loadEnv({ pytest_xdist_auto_num_workers: "8" }, at)).toEqual({});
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
			putMap(w.main, "road", "# Road\n");
			expect(dry([`--worktree=${w.dir}`])).toEqual([
				"linked: advice       docs/maps/road.md: not read as a map (no odin-map block)",
			]);
		},
		TIMEOUT,
	);
});
