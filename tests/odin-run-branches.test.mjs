// tests/odin-run-branches.test.mjs: the branches of a feature with a trial slice
// (src/run-branch.ts, run-trial-end.ts). The rules behind every case: a session works with
// the branch of its own slice checked out; a trial that stands on an old commit of the slice
// below it is never taken into the feature as it is; what the developer read stays until
// the new work is accepted; and a trial that they do not want leaves nothing behind that
// stops the feature, also when it was dropped by half. `odin run` calls these at its start
// and at an answer, as the case with its question shows (and odin-run-trials-asked.test.mjs).

import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { goToBranch } from "../src/run-branch.ts";
import { planAt } from "../src/run-decision.ts";
import { dropTrial, settleTrial } from "../src/run-trial-end.ts";
import { commit, next, S1, S2 } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	builtTrial,
	byHand,
	inSession,
	isThere,
	pick,
	s1Proven,
	s2Proven,
	s2Text,
	TRIAL,
	tip,
} from "./helpers/night-fixtures.mjs";
import { atCall, nightOn, run } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

/** Where an approved trial stays as it was, once it is put on another commit. */
const KEPT = `${TRIAL}.before`;
const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-run-branches-");
afterEach(clean);

/** The morning after the night built s2 as a trial on s1. */
const morning = () => builtTrial(temp());

/** The same; then s1 got a commit more on its own branch. */
const withOldTrial = () => {
	const w = morning();
	git(w.dir, "switch", "-q", "feat/s1");
	w.F = commit(w.dir, "src/a.mjs", "export const a = 3;\n", "s1 again");
	return w;
};
const parentOf = (w, rev) => git(w.main, "rev-parse", `${rev}^`);

describe("work on s1 while the trial of s2 is checked out", () => {
	const plan = { label: "alpha s1", feature: "alpha" };

	it(
		"gets the branch of s1",
		() => {
			const w = morning();
			expect(goToBranch(w.dir, plan)).toContain("checked out feat/s1");
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(tip(w, TRIAL)).toBe(w.Z);
		},
		TIMEOUT,
	);

	it(
		"is done by a session on that branch: odin run checks it out first",
		() => {
			const w = morning();
			const stop = run(w);
			pick(w, stop, "2. Request changes", "2. Request changes: round down");
			expect(branchOf(w.dir)).toBe(TRIAL);
			nightOn(w.main);
			let branch;
			const changes = atCall(w, 1, () => {
				branch = branchOf(w.dir);
				commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1 again");
				w.claude.end();
			});
			run(w, ["--max-steps", "1"], { during: [changes] });
			expect(branch).toBe("feat/s1");
			expect(tip(w, TRIAL)).toBe(w.Z);
			expect(tip(w, "feat/s1")).not.toBe(w.Y);
		},
		TIMEOUT,
	);

	it(
		"does not start over uncommitted work: it says why",
		() => {
			const w = morning();
			put(w.dir, "src/b.mjs", "half\n");
			expect(() => goToBranch(w.dir, plan)).toThrow(/uncommitted files/);
			expect(branchOf(w.dir)).toBe(TRIAL);
		},
		TIMEOUT,
	);
});

describe("an approved trial that was built on an old s1", () => {
	it(
		"is put on the new one, and the work as it was stays until the new one is accepted",
		() => {
			const w = withOldTrial();
			s1Proven(w, w.F);
			accept(w, S1, w.F);
			approveS2(w);
			expect(settleTrial(w.dir).join("\n")).toMatch(
				/put on .*its proofs are owed again/,
			);
			const Z = tip(w, "feat/s1");
			expect(parentOf(w, Z)).toBe(w.F);
			expect(accept(w, S2, Z).data.decision).toBe("refused");
			expect(isThere(w, TRIAL)).toBe(false);
			expect(tip(w, KEPT)).toBe(w.Z);
			s2Proven(w, Z);
			settleTrial(w.dir);
			expect(tip(w, KEPT)).toBe(w.Z);
			expect(accept(w, S2, Z).data.decision).toBe("recorded");
			settleTrial(w.dir);
			expect(isThere(w, KEPT)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"brings none of the old s1 back, also when git's log of that branch is gone",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "reset", "-q", "--hard", w.X);
			w.F = commit(w.dir, "src/a.mjs", "export const a = 3;\n", "s1 anew");
			git(w.dir, "reflog", "expire", "--expire=all", "--all");
			approveS2(w);
			settleTrial(w.dir);
			const Z = tip(w, "feat/s1");
			expect(parentOf(w, Z)).toBe(w.F);
			const files = git(w.main, "ls-tree", "-r", "--name-only", Z);
			expect(files).toContain("src/b.mjs");
			expect(files).not.toContain("tests/a.test.mjs");
		},
		TIMEOUT,
	);

	it(
		"stays as it is when a hook refuses the rebase, and the reason is told",
		() => {
			const w = withOldTrial();
			approveS2(w);
			const hook = put(
				w.main,
				".git/hooks/pre-rebase",
				"#!/bin/sh\necho 'no rebase on Fridays' >&2\nexit 1\n",
			);
			chmodSync(hook, 0o755);
			expect(() => settleTrial(w.dir)).toThrow("no rebase on Fridays");
			expect(tip(w, TRIAL)).toBe(w.Z);
			expect(isThere(w, KEPT)).toBe(false);
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
			rmSync(hook);
			expect(settleTrial(w.dir).join("\n")).toContain("put on");
		},
		TIMEOUT,
	);

	it(
		"that does not go onto the new one is built anew, and its work stays on its branch",
		() => {
			const w = withOldTrial();
			// The same file, changed on both sides.
			git(w.dir, "switch", "-q", TRIAL);
			const old = commit(w.dir, "src/a.mjs", "export const a = 9;\n", "s2 b");
			approveS2(w);
			expect(settleTrial(w.dir).join("\n")).toContain("built anew");
			expect(s2Text(w)).toContain("build_branch: feat/s1\n");
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(tip(w, "feat/s1")).toBe(w.F);
			expect(tip(w, TRIAL)).toBe(old);
			expect(git(w.dir, "status", "--porcelain")).toBe("");
			// The question about s2 names what is left over, and how to delete it.
			s1Proven(w, w.F);
			accept(w, S1, w.F);
			s2Proven(w, commit(w.dir, "src/b.mjs", "b2\n", "s2 anew"));
			const { decisionNotes, label, state } = planAt(w.dir, []);
			expect([label, state]).toEqual(["alpha s2", "accept-owed"]);
			expect(decisionNotes.join(" ")).toContain(`git branch -D ${TRIAL}.`);
			git(w.dir, "branch", "-D", TRIAL);
			expect(planAt(w.dir, []).decisionNotes.join(" ")).not.toContain(TRIAL);
		},
		TIMEOUT,
	);
});

describe("a trial that the developer does not want", () => {
	it(
		"is dropped by the answer to its question, and the feature goes on",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const stop = run(w);
			expect(stop.data.asked).toContain("3. Drop the trial");
			const { exitCode, text } = pick(w, stop, "3. Drop the trial");
			expect(exitCode).toBe(0);
			expect(text).toContain(w.Z.slice(0, 7));
			expect(isThere(w, TRIAL)).toBe(false);
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(s2Text(w)).toContain("build_branch: feat/s1\n");
			const asked = run(w);
			expect(asked.data.asked).not.toContain("Drop the trial");
			// The drop was a no to that contract: only a new yes lets it be approved.
			pick(w, asked, "1. Approve");
			approveS2(w);
			expect(next(w.dir).envelope.next).toBe(`/odin:implement ${w.main}/${S2}`);
		},
		TIMEOUT,
	);

	it(
		"with a commit of their own is kept under another name, and the question says so before",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const own = byHand(w, "src/b.mjs", "mine\n", "my own fix");
			const line = `${git(w.dir, "rev-parse", "--short", own)} my own fix`;
			const notes = planAt(w.dir, []).decisionNotes.join(" ");
			expect(notes).toContain(`so they may be yours: ${line}. To drop`);
			expect(notes).toContain(`on the branch ${TRIAL}.kept.`);
			expect(dropTrial(w.dir, "s2")).toContain(
				`its work stays on ${TRIAL}.kept, since no session is known to have made ${line}`,
			);
			expect(isThere(w, TRIAL)).toBe(false);
			expect(tip(w, `${TRIAL}.kept`)).toBe(own);
			expect(branchOf(w.dir)).toBe("feat/s1");
			// It is no trial any more, and the next question names it.
			expect(planAt(w.dir, []).decisionNotes.join(" ")).toContain(
				`git branch -D ${TRIAL}.kept.`,
			);
		},
		TIMEOUT,
	);

	it(
		"and that got a commit of theirs while a session worked on it is kept too",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			let own;
			inSession(w, "s2", () => {
				own = commit(w.dir, "src/c.mjs", "mine\n", "my own fix");
				return commit(w.dir, "src/b.mjs", "b2\n", "s2 again");
			});
			const line = `${git(w.dir, "rev-parse", "--short", own)} my own fix`;
			const notes = planAt(w.dir, []).decisionNotes.join(" ");
			expect(notes).toContain(`so they may be yours: ${line}. To drop`);
			expect(dropTrial(w.dir, "s2")).toContain(`stays on ${TRIAL}.kept`);
			expect(git(w.dir, "branch", "--contains", own)).toContain(".kept");
		},
		TIMEOUT,
	);

	it(
		"is not half dropped while another worktree has it checked out",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			const other = join(w.main, "..", "third");
			git(w.main, "worktree", "add", "-q", other, TRIAL);
			expect(() => dropTrial(w.dir, "s2")).toThrow("third");
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
			git(w.main, "worktree", "remove", other);
			dropTrial(w.dir, "s2");
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"is a trial again when a drop was cut off after it wrote the slice file",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			put(w.main, S2, s2Text(w).replace(TRIAL, "feat/s1"));
			settleTrial(w.dir);
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
			const { decision_notes: notes } = next(w.dir).envelope.data;
			expect(notes.join(" ")).toContain("s2 is a trial of the night");
		},
		TIMEOUT,
	);

	it(
		"and whose branch they deleted themselves stops nothing",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "branch", "-q", "-D", TRIAL);
			approveS2(w);
			settleTrial(w.dir);
			expect(s2Text(w)).toContain("build_branch: feat/s1\n");
			expect(tip(w, "feat/s1")).toBe(w.Y);
		},
		TIMEOUT,
	);
});

it(
	"the feature's own worktree is not taken for another one, however its path is written",
	() => {
		const w = morning();
		git(w.dir, "switch", "-q", "feat/s1");
		approveS2(w);
		settleTrial(w.dir);
		expect(tip(w, "feat/s1")).toBe(w.Z);
		expect(isThere(w, TRIAL)).toBe(false);
	},
	TIMEOUT,
);
