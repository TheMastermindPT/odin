// tests/odin-run-uncommitted.test.mjs: what `odin run` does before a new session in a
// worktree that holds uncommitted work no session of its own left (src/run-uncommitted.ts,
// run-decision.ts). The rules behind every case: only the developer's own answer lets a
// session start over it; what a session of the run left is never asked about; the files
// stay as they are; and a git status that cannot be read is broken, never "clean". The
// real `claude` is never called.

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
import { provenanceFor } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { atEnd, uncommittedIn } from "../src/run-uncommitted.ts";
import { fakeClaude, result, text, tool } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	S1,
	S2,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { commonDirOf, git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-uncommitted-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const GO_ON = "1. Go on over this work";
const FINISH = "2. Stop, I finish it first";

/** Feature alpha to build in `linked`; the window stands in `main`. */
const toBuild = (intent = {}) => {
	const root = temp();
	const { dir: main } = world(root, { build: false, intent });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { root, main, dir, claude: fakeClaude(`${root}/bin`) };
};

const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

/** `odin run --worktree=<dir> ...args` from the main checkout; without the worktree when
    `isBare`. `during` is what happens while the run waits, one function per wait; `wait`
    is what happens at the wait for the usage limit, which then counts as slept. */
const run = (
	w,
	args = [],
	{ during = [], isBare = false, dir = w.dir, wait } = {},
) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(60_000);
	let slept = 0;
	const outcome = runFeature(isBare ? args : [`--worktree=${dir}`, ...args], {
		cwd: w.main,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: () => Date.now() + slept,
		...(wait === undefined
			? {}
			: {
					wait: (ms) => {
						slept += ms;
						wait();
						return "rested";
					},
				}),
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			nap();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "" };
};

/** The nth call does `act` and ends well. */
const ends = (w, n, act = () => {}) => ({
	during: [
		() => {
			w.claude.called(n);
			act();
			w.claude.end();
		},
	],
});

/** A slice half built by hand: one file changed and staged, two new, one of them staged. */
const byHand = (dir) => {
	put(dir, ".gitignore", ".odin/\nreports/\n");
	put(dir, "src/half.mjs", "export const half = 1;\n");
	git(dir, "add", "-A");
	put(dir, "src/new file.mjs", "export const more = 1;\n");
};

/** What the cycle hook keeps when the developer picks `labels`, one per question, in the
    window at `cwd`. */
const answerInWindow = (cwd, questions, ...labels) => {
	const { status } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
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
		}),
		encoding: "utf-8",
	});
	expect(status).toBe(0);
};

const questionsOf = ({ envelope }) => JSON.parse(envelope.data.asked).questions;

/** The developer picks `label` for the question of `stop`, and the window gives it to
    odin run. A label that is not Odin's is shown as the first option. */
const pick = (w, stop, label) => {
	const questions = questionsOf(stop);
	const [{ options }] = questions;
	if (!options.some((option) => option.label === label))
		options[0].label = label;
	answerInWindow(w.main, questions, label);
	const { id } = stop.envelope.data;
	const args = [`--answer-to=${id}`, `--answer=${label}`];
	const kept = run(w, args, { isBare: true });
	expect(kept.exitCode, JSON.stringify(kept.envelope)).toBe(0);
	return kept;
};

const expectAsks = (outcome, count) => {
	expect(outcome.exitCode, JSON.stringify(outcome.envelope)).toBe(1);
	expect(outcome.envelope.data).toMatchObject({
		stopped: "person",
		state: "uncommitted",
		id: expect.stringMatching(/^[0-9a-f]{8}\.d$/),
	});
	expect(validate(outcome.envelope.data, runCommand.dataSchema)).toEqual([]);
	const [{ question, options }] = questionsOf(outcome);
	expect(options.map(({ label }) => label)).toEqual([GO_ON, FINISH]);
	expect(question).toMatch(
		count === 1
			? /: odin run has no record of leaving 1 uncommitted file in this worktree,/
			: new RegExp(
					`: odin run has no record of leaving ${count} uncommitted files in this worktree,`,
				),
	);
	return outcome.envelope.data.id;
};

const expectStarts = (w, args) => {
	const dry = run(w, ["--dry-run", ...(args ?? [])]);
	expect(dry.exitCode, JSON.stringify(dry.envelope)).toBe(0);
	expect(dry.text).toMatch(/would start a session with/);
};

const listed = (w) =>
	run(w, ["--questions"], { isBare: true }).envelope.data.questions;

const runFolder = (w, dir = w.dir) =>
	join(commonDirOf(w.main), "odin", "run", cycleShardId(dir));
const stateOf = (dir) =>
	git(dir, "status", "--porcelain", "--untracked-files=all") +
	git(dir, "stash", "list") +
	git(dir, "rev-parse", "HEAD");

describe("uncommitted work that no session of odin run left", () => {
	it(
		"the dry run says it and a run asks, before a session starts; the answer starts it, once",
		() => {
			const w = toBuild();
			byHand(w.dir);
			const before = stateOf(w.dir);

			const dry = run(w, ["--dry-run"]);
			expect(dry.exitCode).toBe(0);
			expect(dry.envelope.data).toMatchObject({
				stopped: "dry-run",
				state: "uncommitted",
			});
			expect(dry.text).toMatch(
				/no record of leaving 3 uncommitted files .*another window may still be working .*asks you first/,
			);

			const stop = run(w);
			const id = expectAsks(stop, 3);
			expect(questionsOf(stop)[0].question).toMatch(
				/another window may still be working on them/i,
			);
			expect(questionsOf(stop)[0].options[0].description).toMatch(
				/only when no other window works there/,
			);
			expect(existsSync(join(runFolder(w), "lock"))).toBe(false);
			expect(listed(w)).toMatchObject([
				{ kind: "decision", stage: "uncommitted", id, answered: null },
			]);
			// Saving a file again is no other work.
			put(w.dir, "src/half.mjs", "export const half = 2;\n");
			expect(expectAsks(run(w), 3)).toBe(id);
			expect(w.claude.calls()).toEqual([]);

			const kept = pick(w, stop, GO_ON);
			expect(kept.text).toMatch(/^KEPT: /);
			expect(kept.text).not.toMatch(/Carry it out/);
			expect(listed(w)).toMatchObject([{ id, answered: GO_ON }]);
			put(w.dir, "src/half.mjs", "export const half = 1;\n");
			expectStarts(w);
			expect(stateOf(w.dir)).toBe(before);

			run(w, [], ends(w, 1));
			// That session went over it, so the next one starts unasked.
			run(w, [], ends(w, 2));
			expect(w.claude.calls().map(({ turn }) => turn)).toEqual([
				"--session-id",
				"--session-id",
			]);
			expect(stateOf(w.dir)).toBe(before);
		},
		TIMEOUT,
	);

	it(
		"to stop, or a label that is not Odin's own, starts nothing and leaves it open",
		() => {
			const w = toBuild();
			byHand(w.dir);
			const stop = run(w);
			const { id } = stop.envelope.data;
			const finish = pick(w, stop, FINISH);
			expect(finish.text).toMatch(/^STOPPED: .*nothing starts/);
			expect(finish.envelope.next).toMatch(/^none \(the developer finishes/);
			expect(finish.envelope.data.next).toBe(finish.envelope.next);
			expect(run(w, ["--dry-run"]).envelope.data.state).toBe("uncommitted");
			expect(expectAsks(run(w), 3)).toBe(id);
			expect(listed(w)).toMatchObject([{ id, answered: null }]);
			for (const label of ["Go on over this work", "1. Continuar"]) {
				expect(pick(w, stop, label).text).toMatch(/^NO CHOICE: .*still open/);
				expectAsks(run(w), 3);
			}
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an answer is stale once another file or another commit is there",
		() => {
			const w = toBuild();
			byHand(w.dir);
			const first = run(w);
			pick(w, first, GO_ON);
			put(w.dir, "src/later.mjs", "export const later = 1;\n");
			const second = run(w);
			expect(expectAsks(second, 4)).not.toBe(first.envelope.data.id);
			// Nor is an answer to the old question taken.
			answerInWindow(w.main, questionsOf(first), GO_ON);
			const late = run(
				w,
				[`--answer-to=${first.envelope.data.id}`, `--answer=${GO_ON}`],
				{ isBare: true },
			);
			expect(late.exitCode).toBe(2);
			expect(late.envelope.summary).toMatch(/nothing was kept/);

			pick(w, second, GO_ON);
			expectStarts(w);
			// The commit comes in with main, so that the same step is still next.
			commit(w.main, "docs/n.md", "n\n", "a document");
			git(w.dir, "merge", "-q", "--ff-only", "main");
			expect(expectAsks(run(w), 4)).not.toBe(second.envelope.data.id);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a session that ended before it reached Claude leaves the answer standing",
		() => {
			const w = toBuild();
			byHand(w.dir);
			pick(w, run(w), GO_ON);
			run(w, [], {
				during: [() => w.claude.called(1), () => w.claude.stop({ lines: [] })],
			});
			run(w, [], ends(w, 2));
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"of several features only that one waits, and its answer starts no other",
		() => {
			const w = toBuild();
			const s2 = { contracts: ["s2-v1"], buildBranch: "feat/s2" };
			approved(w.main, S2, sliceText(s2), ["s2-v1"]);
			const other = `${w.root}/other`;
			git(w.main, "worktree", "add", "-q", "-b", "feat/s2", other, "main");
			byHand(w.dir);
			const stop = run(w);
			expectAsks(stop, 3);
			expect(run(w, ["--dry-run"], { dir: other }).text).toMatch(
				/would start a session with/,
			);
			byHand(other);
			const [mine, its] = [stop, run(w, [], { dir: other })].map(
				(one) => one.envelope.data.id,
			);
			expect(its).not.toBe(mine);
			pick(w, stop, GO_ON);
			expectStarts(w);
			expectAsks(run(w, [], { dir: other }), 3);
			expect(listed(w)).toHaveLength(2);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"what git cannot say is broken, never clean",
		() => {
			const w = toBuild();
			byHand(w.dir);
			expect(uncommittedIn(w.dir).paths).toEqual([
				".gitignore",
				"src/half.mjs",
				"src/new file.mjs",
			]);
			writeFileSync(join(gitDirOf(w.dir), "index"), "no index");
			expect(() => uncommittedIn(w.dir)).toThrow(
				/^cannot tell whether uncommitted work is in .*linked: /,
			);
		},
		TIMEOUT,
	);
});

const GAMES = `ODIN-QUESTION ${JSON.stringify({ questions: [{ question: "Which?", header: "Games", multiSelect: false, options: [{ label: "Old" }, { label: "New" }] }] })}`;

/** The nth call wrote a file of its own and dies of an API error. */
const dies = (w, n) => ({
	during: [
		() => w.claude.called(n),
		() =>
			w.claude.stop({
				lines: [
					tool("Write", { file_path: "src/a.mjs" }),
					result("API Error: 500", { is_error: true }),
				],
			}),
	],
});
const ANEW = "2. Start the step anew";
const mine = (w, name = "mine") =>
	put(w.dir, `src/${name}.mjs`, "export const mine = 1;\n");

describe("a file of another window stays its own, whatever led to the new session", () => {
	/** A session that asked; the call that answers it. */
	const asking = (w) => {
		const { envelope } = run(w, [], {
			during: [() => w.claude.called(1), () => w.claude.end(GAMES)],
		});
		expect(envelope.data.stopped).toBe("question");
		return [`--answer-to=${envelope.data.id}`, "--answer=Old"];
	};

	it(
		"written while a question was open: the answered session does not adopt it, also when its run was cut off",
		() => {
			const w = toBuild();
			const answer = asking(w);
			mine(w);
			const cut = () => {
				throw new Error("cut off");
			};
			expect(() =>
				run(w, answer, {
					during: [() => w.claude.called(2), cut],
					isBare: true,
				}),
			).toThrow("cut off");
			run(w, ["--max-steps", "1"], {
				during: [
					() => {
						put(w.dir, "src/own.mjs", "export const own = 1;\n");
						w.claude.end();
					},
				],
			});
			expect(w.claude.calls()).toHaveLength(2);
			const stop = run(w);
			expectAsks(stop, 1);
			pick(w, stop, GO_ON);
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
			expectStarts(w);
		},
		TIMEOUT,
	);

	it(
		"but what the answered session itself changed is the run's own",
		() => {
			const w = toBuild();
			const answer = asking(w);
			run(w, answer, {
				...ends(w, 2, () => mine(w, "own")),
				isBare: true,
			});
			expectStarts(w);
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
		},
		TIMEOUT,
	);

	it(
		"until the session commits it: what it then edits again is the run's own",
		() => {
			const w = toBuild();
			const answer = asking(w);
			mine(w);
			run(w, [...answer, "--max-steps", "3"], {
				during: [
					() => {
						w.claude.called(2);
						// No test of B2, so the preflight wants changes and a session follows.
						const test = 'it("B1: adds", () => {});\n';
						commit(w.dir, "tests/a.test.mjs", test, "s1");
						put(w.dir, "src/mine.mjs", "export const mine = 2;\n");
						w.claude.end();
					},
					...ends(w, 3).during,
				],
				isBare: true,
			});
			expect(w.claude.calls()).toHaveLength(3);
			expect(w.claude.calls()[2].turn).toBe("--session-id");
		},
		TIMEOUT,
	);

	it("a commit of another file, or one that a merge brings, does not end it", () => {
		const w = toBuild();
		mine(w);
		const { head } = uncommittedIn(w.dir);
		const start = { head, own: [], strange: ["src/mine.mjs"] };
		git(w.dir, "commit", "-q", "--allow-empty", "-m", "none");
		put(w.dir, "src/b.mjs", "export const b = 1;\n");
		git(w.dir, "add", "src/b.mjs");
		git(w.dir, "commit", "-q", "-m", "b");
		expect(atEnd(w.dir, start).strange).toEqual(["src/mine.mjs"]);
		rmSync(join(w.dir, "src/mine.mjs"));
		commit(w.main, "src/mine.mjs", "export const mine = 0;\n", "theirs");
		git(w.dir, "merge", "-q", "--no-edit", "main");
		mine(w);
		expect(atEnd(w.dir, start).strange).toEqual(["src/mine.mjs"]);
		// What git cannot say ends nothing.
		git(w.dir, "commit", "-q", "-a", "-m", "mine");
		put(w.dir, "src/mine.mjs", "export const mine = 3;\n");
		expect(atEnd(w.dir, start).strange).toEqual([]);
		for (const lost of [null, "1".repeat(40)])
			expect(atEnd(w.dir, { ...start, head: lost }).strange).toEqual([
				"src/mine.mjs",
			]);
	});

	it("a commit written anew without the file's change, by an amend, ends nothing", () => {
		const w = toBuild();
		commit(w.dir, "src/mine.mjs", "export const mine = 1;\n", "slice");
		put(w.dir, "src/mine.mjs", "export const mine = 2;\n");
		const { head, paths } = uncommittedIn(w.dir);
		const start = { head, own: [], strange: paths };
		put(w.dir, "src/other.mjs", "export const other = 1;\n");
		git(w.dir, "add", "src/other.mjs");
		git(w.dir, "commit", "-q", "--amend", "--no-edit");
		expect(atEnd(w.dir, start).strange).toEqual(["src/mine.mjs"]);
		git(w.dir, "commit", "-q", "-a", "--amend", "--no-edit");
		put(w.dir, "src/mine.mjs", "export const mine = 3;\n");
		expect(atEnd(w.dir, start).strange).toEqual([]);
	});

	it(
		"after the choice to start anew: the question comes again and names it, and the choice then counts for it",
		() => {
			const w = toBuild();
			run(w, [], dies(w, 1));
			const first = run(w);
			expect(questionsOf(first)[0].question).not.toMatch(/no record/);
			pick(w, first, ANEW);
			expectStarts(w);
			mine(w);
			expect(run(w, ["--dry-run"]).envelope.data.state).toBe("interrupted");
			const second = run(w);
			expect(second.envelope.data.state).toBe("interrupted");
			expect(second.envelope.data.id).not.toBe(first.envelope.data.id);
			expect(questionsOf(second)[0].question).toMatch(
				/no record of leaving 1 uncommitted file .*another window may still be working/,
			);
			expect(second.envelope.summary).toMatch(/no record of leaving 1/);
			pick(w, second, ANEW);
			mine(w, "later");
			expect(run(w).envelope.data.state).toBe("interrupted");
			rmSync(join(w.dir, "src/later.mjs"));
			run(w, [], ends(w, 2));
			expect(w.claude.calls()[1].turn).toBe("--session-id");
			expectStarts(w);
		},
		TIMEOUT,
	);

	it(
		"written while the run waited for the usage limit, before any session reached Claude",
		() => {
			const w = toBuild();
			const limit = () => w.claude.limit("You've hit your limit");
			const stop = run(w, [], {
				during: [() => w.claude.called(1), limit],
				wait: () => mine(w),
			});
			expectAsks(stop, 1);
			expect(w.claude.calls()).toHaveLength(1);
			pick(w, stop, GO_ON);
			// The allowed file is no reason to ask at the next wait.
			let isEnded = false;
			const endThird = () => {
				if (isEnded || w.claude.calls().length < 3) return;
				isEnded = true;
				w.claude.end();
			};
			run(w, [], {
				during: [
					() => w.claude.called(2),
					limit,
					...Array(1_000).fill(endThird),
				],
				wait: () => {},
			});
			expect(w.claude.calls().map(({ turn }) => turn)).toEqual(
				Array(3).fill("--session-id"),
			);
		},
		TIMEOUT,
	);
});

describe("the answer says how a step goes on, and nothing else", () => {
	const APPROVAL = {
		question: "Approve the contract alpha/intent?",
		header: "Contract",
		multiSelect: false,
		options: [{ label: "Approve" }, { label: "Change" }],
	};
	const proofIn = (w, dir, kind = "approve") =>
		provenanceFor(`${w.main}/.odin/artifacts/features/alpha/intent.md`, dir, {
			kind,
		}).provenance;

	it(
		"it proves no approval and no acceptance, before and after it is kept, and refuses no genuine one",
		() => {
			const w = toBuild();
			byHand(w.dir);
			const stop = run(w);
			const questions = questionsOf(stop);
			for (const dir of [w.main, w.dir]) {
				for (const label of [GO_ON, FINISH]) {
					answerInWindow(dir, questions, label);
					for (const kind of ["approve", "accept"])
						expect(proofIn(w, dir, kind), `${label} ${kind}`).toBe(null);
				}
				// An approval in the same panel is the developer's own.
				answerInWindow(dir, [APPROVAL, ...questions], "Approve", GO_ON);
				expect(proofIn(w, dir)?.questions[0].answer).toBe("Approve");
			}
			rmSync(join(gitDirOf(w.dir), "odin", "last-answer.json"));
			pick(w, stop, GO_ON);
			for (const dir of [w.main, w.dir])
				for (const kind of ["approve", "accept"])
					expect(proofIn(w, dir, kind)).toBe(null);
			// One given after it counts as always.
			for (const dir of [w.main, w.dir]) {
				answerInWindow(dir, [APPROVAL], "Approve");
				expect(proofIn(w, dir)?.questions[0].answer).toBe("Approve");
			}
		},
		TIMEOUT,
	);
});

describe("nothing is asked", () => {
	it(
		"with a clean tree, ignored files, or Odin's own files",
		() => {
			const w = toBuild();
			expectStarts(w);
			put(w.dir, "node_modules/x/a.mjs", "1\n");
			put(w.dir, ".odin/notes.md", "n\n");
			git(w.dir, "add", "-f", ".odin/notes.md");
			expect(uncommittedIn(w.dir).paths).toEqual([]);
			run(w, [], ends(w, 1));
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"between two sessions of one run, when the first left work for the next",
		() => {
			const w = toBuild({ later: "[s2]" });
			const head = commit(
				w.dir,
				"tests/a.test.mjs",
				'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
				"s1",
			);
			recordAcceptance(`${w.main}/${S1}`, head, w.main);
			const { envelope } = run(w, ["--max-steps", "2"], {
				during: [
					() => {
						w.claude.called(1);
						const s2 = { contracts: ["s2-v1"], buildBranch: "" };
						approved(w.main, S2, sliceText(s2), ["s2-v1"]);
						put(w.dir, "docs/s2.md", "the design\n");
						w.claude.end();
					},
					() => {
						w.claude.called(2);
						put(w.dir, "src/s2.mjs", "export const s2 = 1;\n");
						w.claude.end();
					},
				],
			});
			expect(w.claude.calls(), JSON.stringify(envelope)).toHaveLength(2);
			expect(w.claude.calls()[1].prompt).toMatch(/^\/odin:implement /);
			// Nor by a later run.
			expectStarts(w);
			// What is new since is asked about, and only that.
			put(w.dir, "src/mine.mjs", "export const mine = 1;\n");
			expectAsks(run(w), 1);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"between two sessions with an odin command between them",
		() => {
			const w = toBuild();
			run(w, ["--max-steps", "3"], {
				during: [
					() => {
						w.claude.called(1);
						// No test of B2, so the preflight wants changes.
						commit(
							w.dir,
							"tests/a.test.mjs",
							'it("B1: adds", () => {});\n',
							"s1",
						);
						put(w.dir, "docs/left.md", "for the next step\n");
						w.claude.end();
					},
					() => {
						w.claude.called(2);
						w.claude.end();
					},
				],
			});
			const log = readFileSync(join(runFolder(w), "steps.jsonl"), "utf-8");
			expect(
				[...log.matchAll(/"event":"(starting|command)"/g)].map(([, e]) => e),
			).toEqual(["starting", "command", "starting"]);
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"but what a session left and was committed since is no longer its work",
		() => {
			const w = toBuild();
			run(
				w,
				[],
				ends(w, 1, () => {
					put(w.dir, "src/half.mjs", "export const half = 1;\n");
					put(w.dir, "src/rest.mjs", "export const rest = 1;\n");
				}),
			);
			// The commit comes in with main, so that the same step is still next.
			commit(w.main, "src/half.mjs", "export const half = 1;\n", "half");
			rmSync(join(w.dir, "src/half.mjs"));
			git(w.dir, "merge", "-q", "--ff-only", "main");
			expectStarts(w);
			put(w.dir, "src/half.mjs", "export const half = 2;\n");
			expectAsks(run(w), 1);
		},
		TIMEOUT,
	);

	it(
		"when a session of its own is answered, or an interrupted one starts anew as chosen",
		() => {
			const w = toBuild();
			const { envelope } = run(w, [], {
				during: [() => w.claude.called(1), () => w.claude.end(GAMES)],
			});
			byHand(w.dir);
			run(w, [`--answer-to=${envelope.data.id}`, "--answer=Old"], {
				...dies(w, 2),
				isBare: true,
			});
			expect(w.claude.calls()[1].turn).toBe("--resume");
			// One question names both, so its choice is enough.
			const stop = run(w);
			expect(stop.envelope.data.state).toBe("interrupted");
			expect(questionsOf(stop)[0].question).toMatch(
				/no record of leaving 3 uncommitted files/,
			);
			pick(w, stop, ANEW);
			run(w, [], ends(w, 3));
			expect(w.claude.calls()[2].turn).toBe("--session-id");
		},
		TIMEOUT,
	);

	it(
		"but a log of an earlier version, which does not say what its session left, is asked about once",
		() => {
			const w = toBuild();
			run(
				w,
				[],
				ends(w, 1, () => put(w.dir, "src/a.mjs", "export const a = 1;\n")),
			);
			const file = join(runFolder(w), "steps.jsonl");
			const lines = readFileSync(file, "utf-8").trim().split("\n");
			const old = lines.map((line) => {
				const { left, ...rest } = JSON.parse(line);
				expect(left, line).toBeDefined();
				return `${JSON.stringify(rest)}\n`;
			});
			writeFileSync(file, old.join(""));
			const stop = run(w);
			expectAsks(stop, 1);
			pick(w, stop, GO_ON);
			run(w, [], {
				during: [
					() => w.claude.called(2),
					() => w.claude.print(text("I read the spec.")),
					() => w.claude.end(),
				],
			});
			expectStarts(w);
		},
		TIMEOUT,
	);
});
