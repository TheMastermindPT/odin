// tests/odin-run-kept.test.mjs: no question of `odin run` is lost, and what it says about
// one is true (src/run-panels.ts, run-renamed.ts, run-target.ts, run-decision.ts). The
// rules behind every case: a window that closed with a panel open leaves nothing stuck; a
// question that cannot be found is told, never "no open question"; a printed command works
// from where the caller stands; and an answer that came too late grants nothing, with the
// true reason. The real `claude` is never called (fake-claude.mjs), the hook is the real one.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { provenanceFor } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { validate } from "../src/json-schema-check.ts";
import { runCommand } from "../src/run.ts";
import { result, text } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	next,
	S1,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import {
	answered,
	answerOf,
	builtToAccept,
	GAMES,
	markersOf,
	run,
	shown,
	turn,
	twoWorktrees as worktreesIn,
} from "./helpers/run-window.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { commonDirOf, git, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-kept-");
afterEach(clean);

const MIN = 60_000;

const twoWorktrees = () => worktreesIn(temp());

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
		"the same, shown in the main checkout that drives the run",
		() => {
			const w = twoWorktrees();
			const stop = run(w, [`--worktree=${w.dir}`], {
				dir: w.main,
				during: turn(w, 1, `ODIN-QUESTION ${GAMES}`),
			});
			shown(w.main, "closed", stop.data.asked);
			run(w, [`--answer-to=${stop.data.id}`, "--answer=Old"], {
				dir: w.main,
				during: turn(w, 2, "Done."),
			});
			expect(markersOf(w)).toEqual([]);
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
	/** The lines that a call prints about a renamed branch. */
	const notesOf = ({ said, text: printed }) =>
		[...said, ...printed.split("\n")].filter((line) =>
			line.includes("was renamed to"),
		);

	/** The list and the runs that note it, each once; none of them stops for it. */
	const callsIn = (w) => {
		const list = run(w, ["--questions"], { dir: w.main });
		expect([list.exitCode, list.envelope.summary]).toEqual([
			0,
			"no open question",
		]);
		const runs = [
			run(w, [`--worktree=${w.dir}`], { dir: w.main }),
			run(w, ["--dry-run"]),
			run(w),
		];
		for (const { exitCode, data, told } of runs)
			expect([exitCode, data?.state], told).toEqual([1, "start"]);
		return [list, ...runs];
	};

	it(
		"is one line in the list and in odin run, which go on, and the decision is back with the old name",
		() => {
			const w = twoWorktrees();
			const { id } = builtToAccept(w);
			git(w.dir, "branch", "-m", "feat/s1", "feat/better-name");
			for (const call of callsIn(w)) {
				const notes = notesOf(call);
				expect(notes).toHaveLength(1);
				expect(notes[0]).toMatch(
					/alpha s1.*feat\/s1 was renamed to feat\/better-name.*git branch -m feat\/better-name feat\/s1/,
				);
			}
			git(w.dir, "branch", "-m", "feat/better-name", "feat/s1");
			const { questions } = run(w, ["--questions"]).data;
			expect(questions).toMatchObject([{ id }]);
		},
		TIMEOUT,
	);

	it(
		"is told, each time, when the run stopped before any session, and a new branch for new work is not",
		() => {
			const w = twoWorktrees();
			approvedAgain(w);
			expect(run(w).data.state).toBe("re-approve");
			git(w.dir, "branch", "-m", "feat/s1", "feat/better-name");
			for (const call of callsIn(w)) expect(notesOf(call)).toHaveLength(1);
			git(w.dir, "switch", "-q", "-c", "feat/new-work");
			for (const call of callsIn(w)) expect(notesOf(call)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"is not told once the feature's work is merged into the target",
		() => {
			const w = twoWorktrees();
			builtToAccept(w);
			const { decision } = recordAcceptance(`${w.main}/${S1}`, "HEAD", w.dir);
			expect(decision).toBe("recorded");
			git(w.dir, "branch", "-m", "feat/s1", "feat/next-work");
			expect(notesOf(run(w, ["--questions"]))).toHaveLength(1);
			git(w.main, "merge", "-q", "--no-ff", "-m", "merge", "feat/next-work");
			for (const call of callsIn(w)) expect(notesOf(call)).toEqual([]);
			// The contract changed since: that acceptance is void, and work is owed again.
			approvedAgain(w);
			expect(notesOf(run(w, ["--questions"]))).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"after two renames, names the newest name that the feature's files use",
		() => {
			const w = twoWorktrees();
			builtToAccept(w);
			recordAcceptance(`${w.main}/${S1}`, "HEAD", w.dir);
			const second = { contracts: ["two-v1"], buildBranch: "feat/s2" };
			approved(w.main, S2, sliceText(second), ["two-v1"]);
			git(w.dir, "branch", "-m", "feat/s1", "feat/s2");
			git(w.dir, "branch", "-m", "feat/s2", "feat/x");
			const [note] = notesOf(run(w, ["--questions"]));
			expect(note).toContain("git branch -m feat/x feat/s2");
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
		"from there the next step is the command alone, and the words beside it say from where to give it",
		() => {
			const w = twoWorktrees();
			const command = `odin run --worktree="${w.dir}"`;
			const place = `${command} from the main checkout ${w.main}`;
			const { data } = run(w, [], {
				during: turn(w, 1, `ODIN-QUESTION ${GAMES}`),
			});
			const stop = run(w, [`--answer-to=${data.id}`, "--answer=Old"], {
				dir: w.other,
				during: [
					() => w.claude.called(2),
					() => w.claude.print(text("I read the spec.")),
					() => w.claude.limit("You've hit your limit"),
				],
				wait: () => "interrupted",
			});
			expect(stop.envelope.next, stop.told).toBe(command);
			expect(stop.text).toContain(place);
		},
		TIMEOUT,
	);

	it(
		"so does the row of a worktree where the run can go on",
		() => {
			const w = twoWorktrees();
			run(w, [], { during: turn(w, 1, "Done.") });
			const goesOn = (dir) =>
				/it can go on with (.*)$/m.exec(
					run(w, ["--questions"], { dir }).text,
				)?.[1];
			const command = `odin run --worktree="${w.dir}"`;
			expect(goesOn(w.other)).toBe(
				`${command} from the main checkout ${w.main}`,
			);
			expect(goesOn(w.main)).toBe(command);
			expect(goesOn(w.dir)).toBe("odin run");
		},
		TIMEOUT,
	);

	it(
		"so do a kept answer and its row in the list",
		() => {
			const w = twoWorktrees();
			const { id, asked } = builtToAccept(w);
			answered(w.other, "window", asked, "1. Accept");
			const kept = run(w, [`--answer-to=${id}`, "--answer=1. Accept"], {
				dir: w.other,
			});
			const command = `odin run --worktree="${w.dir}"`;
			const place = `${command} from the main checkout ${w.main}`;
			expect(kept.envelope.next).toBe(command);
			expect(kept.text).toContain(`then go on with ${place}`);
			const list = run(w, ["--questions"], { dir: w.other });
			expect(list.text).toContain(`Carry it out, then ${place}`);
			const fromMain = run(w, ["--questions"], { dir: w.main });
			expect(fromMain.text).toMatch(
				/Carry it out, then odin run --worktree="[^"]*"$/m,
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
			const [question] = JSON.parse(GAMES).questions;
			const own = {
				...question,
				question: "Approve alpha/01-s1?",
				options: [{ label: "Approve" }, { label: "Request changes" }],
			};
			answered(
				w.dir,
				"window",
				JSON.stringify({ questions: [own] }),
				"Approve",
			);
			const { at } = answerOf(w.dir);
			const proof = (now) => provenanceFor(`${w.main}/${S1}`, w.dir, { now });
			expect(proof(Date.parse(at) + LATE)).toMatchObject({
				provenance: null,
				isRefused: true,
				note: expect.stringContaining(
					`; the last one was given at ${at}, too long ago to count: ask them`,
				),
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
			// A panel of a window that closed in the main checkout is over with the start.
			shown(w.main, "closed", asked);
			start(0);
			expect(w.claude.calls()).toHaveLength(1);
			expect(markersOf(w)).toEqual([]);
		},
		TIMEOUT,
	);
});
