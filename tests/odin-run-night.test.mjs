// tests/odin-run-night.test.mjs: a session of `odin run` while `odin night` is on
// (src/run-night.ts). The rules behind every case: a question that the rules of the night
// settle does not stop the run, and is never answered as if the developer had; one that is
// the developer's stays open for them; a program that broke is tried again, not for ever;
// and by day nothing is different. A step that no session asked is in
// odin-run-night-owed.test.mjs, other features in odin-run-night-features.test.mjs. The real
// `claude` is never called.

import { afterEach, describe, expect, it } from "vitest";
import { result, tool } from "./helpers/fake-claude.mjs";
import {
	answerOf,
	atCall,
	build,
	GAMES,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-night-");
afterEach(clean);

const asks = (json = GAMES) => `I read it.\n\nODIN-QUESTION ${json}`;
const aside = JSON.stringify({ aside: true, ...JSON.parse(GAMES) });
const world = ({ night = true } = {}) => {
	const w = twoWorktrees(temp());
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
