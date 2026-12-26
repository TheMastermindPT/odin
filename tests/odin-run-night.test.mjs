// tests/odin-run-night.test.mjs: `odin run` while `odin night` is on (src/run-night.ts).
// The rules behind every case: a question that the rules of the night settle does not stop
// the run, and is never answered as if the developer had; one that is the developer's stays
// open for them; a program that broke is tried again, not for ever; and by day nothing is
// different. The real `claude` is never called.

import { readdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { logAt } from "../src/run-fleet.ts";
import { readRepo } from "../src/status-git.ts";
import { result, tool } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	intentText,
	preflightAt,
	proofLine,
	redAt,
	S1,
	sliceText,
} from "./helpers/next-fixtures.mjs";
import { reviewedAt } from "./helpers/review-fixtures.mjs";
import {
	answerOf,
	atCall,
	build,
	GAMES,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

/** The owner of a run whose process is gone. */
const DEAD = JSON.stringify({
	pid: 2 ** 22 + 1,
	host: hostname(),
	started_at: new Date(),
});

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-night-");
afterEach(clean);

const asks = (json = GAMES) => `I read it.\n\nODIN-QUESTION ${json}`;
const aside = JSON.stringify({ aside: true, ...JSON.parse(GAMES) });
const world = ({ night = true, later } = {}) => {
	const w = twoWorktrees(temp(), { intent: { later } });
	if (night) nightOn(w.main);
	return w;
};
/** The nth call builds the slice and ends well. */
const builds = (w, n) =>
	atCall(w, n, () => {
		build(w);
		w.claude.end();
	});
const rested = () => "rested";

describe("a question while the night is on", () => {
	it(
		"gets the rules of the night, never an answer of the developer, and the run goes on",
		() => {
			const w = world();
			const stop = run(w, ["--max-steps", "3"], {
				during: [...turn(w, 1, asks()), builds(w, 2)],
			});
			const [first, second] = w.claude.calls();
			expect(first.system).toMatch(/The night is on until \d\d:\d\d/);
			// Nothing that it is told besides says the opposite.
			for (const words of [
				"Never answer for the developer",
				"ask the developer as above",
				"tells you to ask the developer, or to use AskUserQuestion, finish",
			])
				expect.soft(first.system).not.toContain(words);
			expect(first.args.join(" ").length).toBeLessThan(6000);
			expect(second).toMatchObject({ turn: "--resume", id: first.id });
			expect(second.prompt).toContain("Nobody answered");
			expect(second.prompt).not.toContain("The developer answers");
			expect(answerOf(w.dir)).toBeNull();
			expect(stop.data.steps.map((s) => s.outcome)).toContain("ok");
		},
		TIMEOUT,
	);

	it(
		"one that the session leaves to the developer stays open, and a later run at night leaves it so",
		() => {
			const w = world();
			const stop = run(w, [], { during: turn(w, 1, asks(aside)) });
			expect(stop.data).toMatchObject({ stopped: "question" });
			expect(JSON.parse(stop.data.asked)).toEqual(JSON.parse(GAMES));
			expect(run(w).data).toMatchObject({
				stopped: "question",
				id: stop.data.id,
			});
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"asked again after the rules were given, it stays open",
		() => {
			const w = world();
			const stop = run(w, [], {
				during: [...turn(w, 1, asks()), ...turn(w, 2, asks())],
			});
			expect(stop.data.stopped).toBe("question");
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"one that was left open before the night gets the rules too",
		() => {
			const w = world({ night: false });
			expect(run(w, [], { during: turn(w, 1, asks()) }).data.stopped).toBe(
				"question",
			);
			nightOn(w.main);
			run(w, ["--max-steps", "1"], { during: [builds(w, 2)] });
			expect(w.claude.calls()[1].prompt).toContain("Nobody answered");
		},
		TIMEOUT,
	);

	it(
		"by day it stops the run, and the session knows no night",
		() => {
			const w = world({ night: false });
			const stop = run(w, [], { during: turn(w, 1, asks()) });
			expect(stop.data.stopped).toBe("question");
			const [{ args, system }] = w.claude.calls();
			expect(system).not.toContain("night");
			expect(args).toContain("--append-system-prompt");
		},
		TIMEOUT,
	);
});

/** Slice s1 built in the worktree, its gates passed, no review on record. */
const proven = (w) => {
	build(w);
	const Y = git(w.dir, "rev-parse", "HEAD");
	const X = git(w.main, "rev-parse", "HEAD");
	preflightAt(w.main, Y, "acceptable", { base: X });
	for (const b of ["B1", "B2"]) redAt(w.main, Y, b, { base: X });
	return { X, Y };
};

describe("a decision that no session asked, while the night is on", () => {
	it(
		"a missing review is made, not left out: twice, then the run stops there",
		() => {
			const w = world();
			proven(w);
			const stop = run(w, [], {
				during: [...turn(w, 1), ...turn(w, 2)],
			});
			expect(w.claude.calls().map((c) => c.prompt)).toEqual(
				Array(2).fill(expect.stringMatching(/^\/odin:implement .*01-s1\.md$/)),
			);
			expect(stop.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
			});
		},
		TIMEOUT,
	);

	it(
		"by day the same decision stops the run, and nothing starts",
		() => {
			const w = world({ night: false });
			proven(w);
			expect(run(w).data.state).toBe("review-or-accept");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a proof that failed is given to a session to repair, and never read as passed",
		() => {
			const w = world();
			const { X, Y } = proven(w);
			proofLine(w.main, {
				kind: "red",
				commit: Y,
				base: X,
				verdict: "changes-required",
				tests: [
					{
						id: "tests/a.test.mjs::B1: adds",
						behaviour: "B1",
						bucket: "skipped",
						two_sided: null,
						two_sided_why: null,
					},
				],
			});
			const stop = run(w, [], { during: [...turn(w, 1), ...turn(w, 2)] });
			expect(w.claude.calls()[0].prompt).toMatch(/^\/odin:implement /);
			expect(stop.data).toMatchObject({ state: "proof-failed" });
		},
		TIMEOUT,
	);

	it(
		"more steps than a run by day takes are no end of the night",
		() => {
			const w = world();
			const edits = (n) =>
				atCall(w, n, () => {
					commit(w.dir, "src/a.mjs", `export const a = ${n};\n`, "s1");
					w.claude.end();
				});
			const stop = run(w, [], {
				during: [builds(w, 1), edits(2), edits(3), edits(4)],
				most: 540_000,
			});
			// Each new commit owes its preflight and two reds; the third session that changes
			// the code and gets no review on record is the last.
			expect(stop.data.steps).toHaveLength(16);
			expect(stop.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
			});
		},
		// Sixteen steps in one test, on a computer that may be busy.
		scaled(600_000),
	);
});

/** The same with clear reviews: it waits only for the developer. */
const waiting = (w) => {
	const { X, Y } = proven(w);
	reviewedAt(w.main, { slice: "parse-v1", file: S1, base: X, commit: Y });
	return { X, Y };
};

describe("a slice that is proven and waits for its acceptance", () => {
	it(
		"is the base of the next one at night: its design starts, and is told the commit",
		() => {
			const w = world({ later: "[s2]" });
			const { Y } = waiting(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			const [call] = w.claude.calls();
			expect(call.prompt).toMatch(/^\/odin:design .*intent\.md s2$/);
			expect(call.system).toContain(`s1 at ${Y} is the base`);
			nightOff(w.main);
			const day = run(w);
			expect(day.data).toMatchObject({
				stopped: "person",
				state: "accept-owed",
			});
			const evidence = readdirSync(`${w.main}/.odin/evidence`, {
				recursive: true,
			});
			expect(evidence.filter((name) => /accepted-/.test(name))).toEqual([]);
			expect(day.data.asked).toContain("do you accept the result?");
		},
		TIMEOUT,
	);

	it(
		"with no other slice planned, the whole feature is reviewed, and that choice is told",
		() => {
			const w = world();
			waiting(w);
			const stop = run(w, [], { during: [...turn(w, 1), ...turn(w, 2)] });
			expect(w.claude.calls()[0].prompt).toBe("/odin:deep-review");
			expect(stop.data.state).toBe("deep-review-owed");
			nightOff(w.main);
			expect(run(w).data.asked).toMatch(
				/Procedure #1 taken in the night without you: .*whole feature/,
			);
		},
		TIMEOUT,
	);

	it(
		"by day it stops the run",
		() => {
			const w = world({ night: false, later: "[s2]" });
			waiting(w);
			expect(run(w).data.state).toBe("accept-owed");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("a feature that waits for the developer at night", () => {
	const BETA = ".odin/artifacts/features/beta";
	/** Feature beta in the worktree `other`; a session of it asked by day when `isBegun`. */
	const twoFeatures = ({ isBegun }) => {
		const w = world({ night: false });
		const intent = intentText({ branch: "feat/beta" });
		approved(w.main, `${BETA}/intent.md`, intent, ["alpha"]);
		const slice = { contracts: ["b-v1"], branch: "feat/beta" };
		const text = sliceText({ ...slice, buildBranch: "feat/other" });
		const own = text.replace("src/a.mjs", "src/b.mjs");
		approved(w.main, `${BETA}/slices/01-b1.md`, own, ["b-v1"]);
		if (isBegun) run(w, [], { dir: w.other, during: turn(w, 1, asks()) });
		nightOn(w.main);
		return { ...w, first: w.claude.calls().length + 1 };
	};

	it(
		"makes room for another one that odin run was at",
		() => {
			const w = twoFeatures({ isBegun: true });
			const stop = run(w, [], {
				during: [
					...turn(w, w.first, asks(aside)),
					...turn(w, w.first + 1, asks(aside)),
				],
			});
			const [, alpha, beta, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(alpha.cwd).toMatch(/linked$/);
			expect(beta).toMatchObject({
				turn: "--resume",
				cwd: expect.stringMatching(/other$/),
			});
			expect(stop.data.stopped).toBe("question");
			expect(stop.said.join("\n")).toMatch(/goes on with .*other/);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a Claude window is open in its worktree",
			({ other }) =>
				JSON.stringify([
					{ sessionId: "x", pid: process.pid, cwd: other, name: "work" },
				]),
			/other is left alone: a Claude session is open there/,
		],
		[
			"Claude Code does not say which sessions are open",
			() => "no such command",
			/other is left alone: .*does not say/,
		],
	])(
		"but not when %s",
		(_, agents, told) => {
			const w = twoFeatures({ isBegun: true });
			writeFileSync(`${w.root}/bin/agents.txt`, agents(w));
			const stop = run(w, [], { during: turn(w, w.first, asks(aside)) });
			expect(w.claude.calls()).toHaveLength(w.first);
			expect(stop.said.filter((line) => told.test(line))).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		[
			"was killed or stopped with Ctrl+C",
			(folder) => put(folder, "lock/owner.json", DEAD),
		],
		[
			"was stopped with Ctrl+C while it waited",
			(folder) => put(folder, "stopped.json", "{}\n"),
		],
	])(
		"but not for one whose own odin run %s",
		(_, leaves) => {
			const w = twoFeatures({ isBegun: true });
			const { commonDir } = readRepo(w.main);
			leaves(logAt({ commonDir, root: w.main }, w.other).root);
			const stop = run(w, [], { during: turn(w, w.first, asks(aside)) });
			expect(w.claude.calls()).toHaveLength(w.first);
			expect(stop.said.join("\n")).toMatch(
				/other is left alone: .*was stopped/,
			);
			// Started again by hand, it goes on.
			run(w, [], { dir: w.other, during: turn(w, w.first + 1, asks(aside)) });
			expect(w.claude.calls()).toHaveLength(w.first + 1);
		},
		TIMEOUT,
	);

	it(
		"but not when Claude's usage limit stops the run: it holds for every feature",
		() => {
			const w = twoFeatures({ isBegun: true });
			const at = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
			const month = at.toLocaleString("en", {
				month: "short",
				timeZone: "UTC",
			});
			const day = `${month} ${at.getUTCDate()}`;
			const words = `You've hit your weekly limit · resets ${day}, 11pm (UTC)`;
			const limited = atCall(w, w.first, () =>
				w.claude.stop({ lines: [result(words, { is_error: true })] }),
			);
			const stop = run(w, [], { during: [limited] });
			expect(stop.exitCode).toBe(2);
			expect(stop.told).toContain("usage limit");
			expect(w.claude.calls()).toHaveLength(w.first);
			expect(stop.said.join("\n")).not.toContain("other is left alone");
		},
		TIMEOUT,
	);

	it(
		"but not for one that the developer never started",
		() => {
			const w = twoFeatures({ isBegun: false });
			run(w, [], { during: turn(w, w.first, asks(aside)) });
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("a session that broke off while the night is on", () => {
	const WRITES = tool("Write", { file_path: "src/a.mjs" });
	const ERROR = result("API Error: 400 bad request", { is_error: true });
	const dies = (w, n) => [
		atCall(w, n, () => w.claude.stop({ lines: [WRITES, ERROR] })),
	];

	it(
		"goes on after a wait, in the same session",
		() => {
			const w = world();
			run(w, ["--max-steps", "2"], {
				during: [...dies(w, 1), builds(w, 2)],
				wait: rested,
			});
			const [first, second] = w.claude.calls();
			expect(second).toMatchObject({ turn: "--resume", id: first.id });
			expect(second.prompt).toContain("You were interrupted");
		},
		TIMEOUT,
	);

	it(
		"is not tried for ever",
		() => {
			const w = world();
			const stop = run(w, [], {
				during: [1, 2, 3, 4].flatMap((n) => dies(w, n)),
				wait: rested,
			});
			expect(stop.exitCode).toBe(2);
			expect(stop.told).toContain("API Error: 400");
			expect(w.claude.calls()).toHaveLength(4);
		},
		TIMEOUT,
	);

	it(
		"by day ends the run at once",
		() => {
			const w = world({ night: false });
			expect(run(w, [], { during: dies(w, 1) }).exitCode).toBe(2);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);
});
