// tests/odin-run-night-owed.test.mjs: what `odin run` does at night with a step that waits
// for the developer and that no session asked (src/run-night.ts nightPlan). The rules behind
// every case: a missing review is made and a failed proof repaired, a few times and never
// left out; a proven slice is the base of the next work and stays unaccepted; and by day the
// run stops as ever. The real `claude` is never called.

import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { preflightAt, proofLine, redAt, S1 } from "./helpers/next-fixtures.mjs";
import { reviewedAt } from "./helpers/review-fixtures.mjs";
import {
	build,
	nightOff,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { git, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-night-owed-");
afterEach(clean);

const world = ({ night = true, later } = {}) => {
	const w = twoWorktrees(temp(), { intent: { later } });
	if (night) nightOn(w.main);
	return w;
};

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
