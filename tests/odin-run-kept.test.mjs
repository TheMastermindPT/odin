// tests/odin-run-kept.test.mjs: no question of `odin run` is lost, and what it says about
// one is true (src/run-panels.ts, run-renamed.ts, run-target.ts, run-decision.ts). The
// rules behind every case: a window that closed with a panel open leaves nothing stuck; a
// question that cannot be found is told, never "no open question"; a printed command works
// from where the caller stands; and an answer that came too late grants nothing, with the
// true reason. The real `claude` is never called (fake-claude.mjs), the hook is the real one.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { provenanceFor } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { fakeClaude, result, text } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	next,
	S1,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, gitDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-kept-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const MIN = 60_000;
const GAMES = JSON.stringify({
	questions: [
		{
			question: "Which games?",
			header: "Games",
			multiSelect: false,
			options: [{ label: "Recent" }, { label: "Old" }],
		},
	],
});

/** Feature alpha to build in `linked`, and a second linked worktree with nothing in it. */
const twoWorktrees = () => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const [dir, other] = [`${root}/linked`, `${root}/other`];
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
	commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
};

/** `odin run ...args` in `dir`, `late` ms from now; `during` is one act per wait. */
const run = (w, args = [], { dir = w.dir, during = [], late = 0 } = {}) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(90_000);
	const outcome = runFeature(args, {
		cwd: dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: () => Date.now() + late,
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	const { summary, diagnostics, data } = envelope;
	const told = [summary, ...diagnostics].join("\n");
	return { exitCode, envelope, data, said, told, text: outcome.text ?? "" };
};

const turn = (w, n, words) => [
	() => w.claude.called(n),
	() => w.claude.end(words),
];

/** The slice built by its session: the run stops at the acceptance. */
const builtToAccept = (w, args = [], dir = w.dir) => {
	const stop = run(w, args, {
		dir,
		during: [
			() => {
				w.claude.called(1);
				build(w);
				w.claude.end();
			},
		],
	});
	expect(stop.data?.id, stop.told).toMatch(/\.d$/);
	return stop.data;
};

/** The cycle hook gets `event` about the panel `asked` in the window `session`. */
const hook = (cwd, session, asked, event) => {
	const { questions } = JSON.parse(asked);
	const { status, stdout } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
			tool_name: "AskUserQuestion",
			tool_use_id: `toolu_${session}`,
			session_id: session,
			cwd,
			tool_input: { questions },
			...event(questions),
		}),
		encoding: "utf-8",
	});
	expect([status, stdout]).toEqual([0, ""]);
};

/** A window shows the panel; it is answered only by `answered`. */
const shown = (cwd, session, asked) =>
	hook(cwd, session, asked, () => ({ hook_event_name: "PreToolUse" }));

const answered = (cwd, session, asked, label) =>
	hook(cwd, session, asked, ([{ question }]) => ({
		hook_event_name: "PostToolUse",
		tool_response: { answers: { [question]: label } },
	}));

const markersOf = (w) => {
	const folder = join(commonDirOf(w.main), "odin", "asks");
	return existsSync(folder) ? readdirSync(folder) : [];
};

const answerOf = (dir) => {
	const file = `${gitDirOf(dir)}/odin/last-answer.json`;
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : null;
};

const stateOf = (dir) => next(dir).envelope.data?.state;

describe("a window that closed with a panel open, in the feature's own worktree", () => {
	it(
		"the decision is still listed and asked under its id, and a new answer to it counts",
		() => {
			const w = twoWorktrees();
			const { id, asked } = builtToAccept(w);
			shown(w.dir, "closed", asked);

			const list = run(w, ["--questions"]);
			expect(list.exitCode, list.text).toBe(1);
			expect(list.data.questions).toMatchObject([{ kind: "decision", id }]);
			const again = run(w);
			expect(again.data, again.text).toMatchObject({ id, asked });

			shown(w.dir, "new", asked);
			answered(w.dir, "new", asked, "1. Accept");
			const kept = run(w, [`--answer-to=${id}`, "--answer=1. Accept"]);
			expect(kept.exitCode, kept.told).toBe(0);
			expect(answerOf(w.dir)).toMatchObject({
				decision: { id, grants: "accept" },
			});
			// The dead panel is over with it, also for a plain odin next.
			expect(markersOf(w)).toEqual([]);
			expect(stateOf(w.dir)).not.toBe("question-open");
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"an unanswered panel grants nothing: the answer has to be given",
		() => {
			const w = twoWorktrees();
			const { id, asked } = builtToAccept(w);
			shown(w.dir, "closed", asked);
			const kept = run(w, [`--answer-to=${id}`, "--answer=1. Accept"]);
			expect(kept.exitCode).toBe(2);
			expect(kept.told).toMatch(/is not to .*nothing was kept/);
			expect(answerOf(w.dir)).toBe(null);
			expect(markersOf(w)).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"the question of a session, once answered, leaves no panel that stops the run",
		() => {
			const w = twoWorktrees();
			const stop = run(w, [], {
				during: turn(w, 1, `ODIN-QUESTION ${GAMES}`),
			});
			shown(w.dir, "closed", stop.data.asked);
			// A panel about something else in that worktree stays.
			const other = GAMES.replace("Which games?", "Which colour?");
			shown(w.other, "elsewhere", GAMES);
			const done = run(w, [`--answer-to=${stop.data.id}`, "--answer=Old"], {
				during: turn(w, 2, "Done."),
			});
			expect(done.data, done.told).toMatchObject({
				stopped: "nothing-changed",
			});
			expect(markersOf(w)).toEqual(["toolu_elsewhere.json"]);
			shown(w.dir, "second", other);
			expect(stateOf(w.dir)).toBe("question-open");
		},
		TIMEOUT,
	);

	it(
		"a question that is not odin run's stops it, with the way out, and is never listed as nothing",
		() => {
			const w = twoWorktrees();
			builtToAccept(w);
			shown(w.dir, "closed", GAMES);
			const way = /if that session is gone, delete its marker .*toolu_closed/;
			const stop = run(w);
			expect(stop.exitCode).toBe(1);
			expect(stop.data).toMatchObject({ state: "question-open", id: null });
			expect(stop.text).toMatch(way);

			const list = run(w, ["--questions"]);
			expect(list.exitCode).toBe(1);
			expect(list.text).toMatch(way);
			expect(list.text).not.toMatch(/^no open question|it can go on/m);
			expect(list.data.ready).toEqual([]);
			expect(validate(list.data, runCommand.dataSchema)).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("a branch that was renamed while a decision waits", () => {
	it(
		"is told by the list and by odin run, and the decision is back with the old name",
		() => {
			const w = twoWorktrees();
			const { id } = builtToAccept(w);
			git(w.dir, "branch", "-m", "feat/s1", "feat/better-name");
			const why =
				/alpha s1.*feat\/s1 was renamed to feat\/better-name.*git branch -m feat\/better-name feat\/s1/;
			const calls = [
				run(w, ["--questions"], { dir: w.main }),
				run(w, [`--worktree=${w.dir}`], { dir: w.main }),
				run(w, ["--dry-run"]),
			];
			for (const { exitCode, told } of calls) {
				expect(exitCode, told).toBe(2);
				expect(told).toMatch(why);
				expect(told).not.toMatch(/no open question|\/odin:discover/);
			}
			git(w.dir, "branch", "-m", "feat/better-name", "feat/s1");
			const { questions } = run(w, ["--questions"]).data;
			expect(questions).toMatchObject([{ id }]);
		},
		TIMEOUT,
	);

	it(
		"is told too when the run stopped before any session, and a new branch for new work is not",
		() => {
			const w = twoWorktrees();
			approvedAgain(w);
			expect(run(w).data.state).toBe("re-approve");
			git(w.dir, "branch", "-m", "feat/s1", "feat/better-name");
			for (const args of [["--questions"], []]) {
				const { exitCode, told } = run(w, args);
				expect([exitCode, told]).toEqual([
					2,
					expect.stringContaining("was renamed to feat/better-name"),
				]);
			}
			git(w.dir, "switch", "-q", "-c", "feat/new-work");
			const list = run(w, ["--questions"]);
			expect([list.exitCode, list.envelope.summary]).toEqual([
				0,
				"no open question",
			]);
		},
		TIMEOUT,
	);
});

/** The contract of s1 changed, so that its approval is owed again. */
const approvedAgain = (w) =>
	writeFileSync(`${w.main}/${S1}`, sliceText({ ids: ["B1"] }));

describe("the command that a stop prints works from where the caller stands", () => {
	const failed = (w, n) => [
		() => w.claude.called(n),
		() => w.claude.print(text("I read the spec.")),
		() => w.claude.stop({ lines: [result("Broken", { is_error: true })] }),
	];
	const limited = (w) => [
		() => w.claude.called(1),
		() => w.claude.print(text("I read the spec.")),
		() => w.claude.limit("You've hit your limit · resets Jan 1, 2pm (UTC)"),
	];

	it.each([
		["a session that failed", failed],
		["the usage limit", limited],
	])(
		"%s: the worktree is named from the main checkout, and not from its own",
		(_, during) => {
			for (const isMain of [true, false]) {
				const w = twoWorktrees();
				const stop = isMain
					? run(w, [`--worktree=${w.dir}`], {
							dir: w.main,
							during: during(w, 1),
						})
					: run(w, [], { during: during(w, 1) });
				expect(stop.exitCode).toBe(2);
				expect(stop.told).toMatch(
					isMain
						? /[Rr]un odin run --worktree="[^"]*linked" again/
						: /[Rr]un odin run again/,
				);
			}
		},
		TIMEOUT,
	);

	it(
		"a feature that the call named stays named",
		() => {
			const w = twoWorktrees();
			const stop = run(w, ["--feature=alpha"], { during: failed(w, 1) });
			expect(stop.told).toContain("run odin run --feature alpha again");
		},
		TIMEOUT,
	);

	it(
		"from another linked worktree, where --worktree is refused, it names the main checkout",
		() => {
			const w = twoWorktrees();
			const { data } = run(w, [], {
				during: turn(w, 1, `ODIN-QUESTION ${GAMES}`),
			});
			const stop = run(w, [`--answer-to=${data.id}`, "--answer=Old"], {
				dir: w.other,
				during: failed(w, 2),
			});
			expect(stop.told).toContain(
				`run odin run --worktree="${w.dir}" from the main checkout ${w.main} again`,
			);
		},
		TIMEOUT,
	);

	it(
		"an interrupted step is still told by its reason, without the advice in it",
		() => {
			const w = twoWorktrees();
			run(w, [`--worktree=${w.dir}`], {
				dir: w.main,
				during: [
					() => w.claude.called(1),
					() =>
						w.claude.print({
							type: "assistant",
							message: {
								content: [{ type: "tool_use", name: "Bash", input: {} }],
							},
						}),
					() =>
						w.claude.stop({ lines: [result("Broken", { is_error: true })] }),
				],
			});
			const { data } = run(w, [`--worktree=${w.dir}`], { dir: w.main });
			expect(data.state).toBe("interrupted");
			expect(data.asked).toContain("was interrupted (Broken, exit ");
			expect(data.asked).not.toContain("run odin run");
		},
		TIMEOUT,
	);
});

it("every odin accept --commit call in the guide names its commit", () => {
	const guide = readFileSync(
		new URL("../skills/_shared/odin-commands.md", import.meta.url),
		"utf-8",
	);
	const calls = guide.match(/`odin accept [^`]*--commit[^`]*`/g) ?? [];
	expect(calls.length).toBeGreaterThan(1);
	for (const call of calls) expect(call).toMatch(/--commit <[^>]+>/);
});

describe("an answer that is used too late", () => {
	const LATE = 20 * MIN;

	it(
		"a decision: refused as too old, never as one to something else, and nothing is kept",
		() => {
			const w = twoWorktrees();
			const { id, asked } = builtToAccept(w, [`--worktree=${w.dir}`], w.main);
			answered(w.main, "window", asked, "1. Accept");
			const give = (late) =>
				run(w, [`--answer-to=${id}`, "--answer=1. Accept"], {
					dir: w.main,
					late,
				});
			const refused = give(LATE);
			expect(refused.exitCode).toBe(2);
			expect(refused.told).toMatch(
				/answer to [0-9a-f]{8}\.d .*was given at .*only one of the last 15 min counts.*nothing was kept.*ask it there again/,
			);
			expect(refused.told).not.toContain("is not to");
			expect(answerOf(w.dir)).toBe(null);
			expect(give(0).exitCode).toBe(0);

			// An answer to something else is still told as that.
			answered(w.main, "window", GAMES, "Old");
			const elsewhere = run(w, [`--answer-to=${id}`, "--answer=2"], {
				dir: w.main,
			});
			expect(elsewhere.told).toContain(`is not to ${id}`);
		},
		TIMEOUT,
	);

	it(
		"an approval recorded after a long wait: no proof, with the time of the answer and a way on",
		() => {
			const w = twoWorktrees();
			answered(w.dir, "window", GAMES, "Old");
			const { at } = answerOf(w.dir);
			const proof = (now) => provenanceFor(`${w.main}/${S1}`, w.dir, { now });
			expect(proof(Date.parse(at) + LATE)).toEqual({
				provenance: null,
				note: `no human answer in the last 15 min in this worktree; the last one was given at ${at}, too long ago to count: ask the developer again, then record it again`,
			});
			expect(proof(Date.parse(at)).provenance).not.toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an answer kept for a feature, recorded late from the main checkout: the same",
		() => {
			const w = twoWorktrees();
			const { id, asked } = builtToAccept(w, [`--worktree=${w.dir}`], w.main);
			answered(w.main, "window", asked, "1. Accept");
			run(w, [`--answer-to=${id}`, "--answer=1. Accept"], { dir: w.main });
			const { at } = answerOf(w.dir);
			const { provenance, note } = provenanceFor(`${w.main}/${S1}`, w.main, {
				kind: "accept",
				now: Date.parse(at) + LATE,
			});
			expect(provenance).toBe(null);
			expect(note).toContain(`was given at ${at}, too long ago to count`);
		},
		TIMEOUT,
	);

	it(
		"Start anyway: the same question is asked again, and it is said why",
		() => {
			const w = twoWorktrees();
			const beta = ".odin/artifacts/features/beta/slices/01-s1.md";
			const names = { branch: "feat/other", buildBranch: "feat/other" };
			approved(w.main, beta, sliceText({ ...names, contracts: ["beta-v1"] }), [
				"beta-v1",
			]);
			commit(w.other, "src/a.mjs", "export const a = 2;\n", "beta");
			const lock = join(
				commonDirOf(w.main),
				"odin",
				"run",
				cycleShardId(w.other),
				"lock",
			);
			mkdirSync(lock, { recursive: true });
			writeFileSync(
				join(lock, "owner.json"),
				JSON.stringify({ pid: process.pid, host: hostname() }),
			);
			const start = (late) =>
				run(w, [`--worktree=${w.dir}`], {
					dir: w.main,
					late,
					during: late === 0 ? turn(w, 1, "Done.") : [],
				});
			const first = start(1);
			expect(first.data?.stopped, first.told).toBe("overlap");
			expect(first.said.join("\n")).not.toContain("asked again");
			const { id, asked } = first.data;
			answered(w.main, "window", asked, "Start anyway");
			const again = start(LATE);
			expect(again.data).toMatchObject({ stopped: "overlap", id });
			expect(again.said.join("\n")).toMatch(
				/"Start anyway" was given at .*only one of the last 15 min counts.*asked again/,
			);
			expect(w.claude.calls()).toEqual([]);
			start(0);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
