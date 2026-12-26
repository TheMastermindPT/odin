// tests/odin-run-branches.test.mjs: the branches of a feature with a trial slice
// (src/run-branch.ts, run-trial.ts). The rules behind every case: a session works with the
// branch of its own slice checked out; a trial that stands on an old commit of the slice
// below it is never taken into the feature as it is; and a trial that the developer does
// not want leaves nothing behind that stops the feature. The real `claude` is never called.

import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { commit, next, S1, S2 } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	isThere,
	pick,
	s1Proven,
	s2Proven,
	s2Text,
	TRIAL,
	tip,
	trialNight,
} from "./helpers/night-fixtures.mjs";
import { atCall, nightOff, run, turn } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

/** Where an approved trial stays as it was, once it is put on another commit. */
const KEPT = `${TRIAL}.before`;
const TIMEOUT = scaled(300_000);
const { temp, clean } = temps("odin-run-branches-");
afterEach(clean);

/** The morning after the night built s2 as a trial on s1. */
const morning = () => {
	const w = trialNight(temp());
	nightOff(w.main);
	return w;
};

/** The same; then s1 got a commit more on its own branch and was accepted there. */
const withOldTrial = () => {
	const w = morning();
	git(w.dir, "switch", "-q", "feat/s1");
	w.F = commit(w.dir, "src/a.mjs", "export const a = 3;\n", "s1 again");
	s1Proven(w, w.F);
	expect(accept(w, S1, w.F).data.decision).toBe("recorded");
	return w;
};

describe("a session about s1 while the trial of s2 is checked out", () => {
	it(
		"works on the branch of s1",
		() => {
			const w = trialNight(temp());
			const { exitCode } = runCli(
				[
					...["night", "took", "--slice=s1", "--kind=product"],
					...["--what=How are sums rounded?", "--took=up", "--instead=down"],
					...["--why=w", "--undo=u"],
				],
				{ cwd: w.dir },
			);
			expect(exitCode).toBe(0);
			nightOff(w.main);
			expect(branchOf(w.dir)).toBe(TRIAL);
			pick(w, run(w), "2. Turn it round");
			let branch;
			const changes = atCall(w, 3, () => {
				branch = branchOf(w.dir);
				s1Proven(w, commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1"));
				w.claude.end();
			});
			run(w, [], { during: [changes] });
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
			pick(w, run(w), "2. Request changes", "2. Request changes: round down");
			put(w.dir, "src/b.mjs", "half\n");
			const stop = run(w);
			expect(w.claude.calls()).toHaveLength(2);
			expect(branchOf(w.dir)).toBe(TRIAL);
			expect(stop.exitCode).not.toBe(0);
		},
		TIMEOUT,
	);
});

describe("a trial that was built on an old s1", () => {
	it(
		"is told as such, and once approved it is put on the new one with its proofs owed again",
		() => {
			const w = withOldTrial();
			const asked = run(w);
			expect(asked.data.state).toBe("approve");
			expect(asked.data.asked).toContain("built on an old s1");
			approveS2(w);
			const stop = run(w, ["--max-steps", "1"]);
			expect(stop.said.join("\n")).toMatch(
				/put on .*its proofs are owed again/,
			);
			expect(stop.said.join("\n")).toContain("preflight");
			const Z = tip(w, "feat/s1");
			expect(Z).not.toBe(w.Z);
			expect(git(w.main, "rev-parse", `${Z}^`)).toBe(w.F);
			expect(accept(w, S2, Z).data.decision).toBe("refused");
			expect(isThere(w, TRIAL)).toBe(false);
			// The work that the developer read stays until the new one is accepted.
			expect(tip(w, KEPT)).toBe(w.Z);
			s2Proven(w, Z);
			run(w);
			expect(tip(w, KEPT)).toBe(w.Z);
			expect(accept(w, S2, Z).data.decision).toBe("recorded");
			run(w, ["--max-steps", "1"], { during: turn(w, 3) });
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
			s1Proven(w, w.F);
			expect(accept(w, S1, w.F).data.decision).toBe("recorded");
			git(w.dir, "reflog", "expire", "--expire=all", "--all");
			approveS2(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 3) });
			const Z = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${Z}^`)).toBe(w.F);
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
			const stop = run(w);
			expect(stop.exitCode).not.toBe(0);
			expect(stop.told).toContain("no rebase on Fridays");
			expect(w.claude.calls()).toHaveLength(2);
			expect(tip(w, TRIAL)).toBe(w.Z);
			expect(isThere(w, KEPT)).toBe(false);
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
			rmSync(hook);
			expect(run(w, ["--max-steps", "1"]).said.join("\n")).toContain("put on");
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
			run(w, ["--max-steps", "1"], { during: turn(w, 3) });
			expect(w.claude.calls()[2].prompt).toBe(
				`/odin:implement ${w.main}/${S2}`,
			);
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(tip(w, "feat/s1")).toBe(w.F);
			expect(tip(w, TRIAL)).toBe(old);
			expect(git(w.dir, "status", "--porcelain")).toBe("");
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
			expect(next(w.dir).envelope.data.state).toBe("approve");
			const asked = run(w);
			expect(asked.data.asked).not.toContain("Drop the trial");
			pick(w, asked, "1. Approve");
			approveS2(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 3) });
			expect(w.claude.calls()[2].prompt).toBe(
				`/odin:implement ${w.main}/${S2}`,
			);
		},
		TIMEOUT,
	);

	it(
		"is not half dropped while another worktree has it checked out",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const stop = run(w);
			git(w.dir, "switch", "-q", "feat/s1");
			const other = join(w.main, "..", "third");
			git(w.main, "worktree", "add", "-q", other, TRIAL);
			const refused = pick(w, stop, "3. Drop the trial");
			expect(refused.exitCode).not.toBe(0);
			expect(refused.told).toContain("third");
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
			git(w.main, "worktree", "remove", other);
			const again = run(w);
			expect(again.data.asked).toContain("3. Drop the trial");
			expect(pick(w, again, "3. Drop the trial").exitCode).toBe(0);
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"is offered again when a drop was cut off after it wrote the slice file",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			git(w.dir, "switch", "-q", "feat/s1");
			put(w.main, S2, s2Text(w).replace(TRIAL, "feat/s1"));
			const stop = run(w);
			expect(stop.data.asked).toContain("s2 is a trial of the night");
			expect(stop.data.asked).toContain("3. Drop the trial");
			expect(s2Text(w)).toContain(`build_branch: ${TRIAL}\n`);
		},
		TIMEOUT,
	);

	it(
		"and whose branch they deleted themselves stops nothing",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "branch", "-q", "-D", TRIAL);
			approveS2(w);
			const stop = run(w, ["--max-steps", "1"], { during: turn(w, 3) });
			expect(stop.said.join("\n")).not.toContain("went on");
			expect(w.claude.calls()[2].prompt).toBe(
				`/odin:implement ${w.main}/${S2}`,
			);
			expect(s2Text(w)).toContain("build_branch: feat/s1\n");
		},
		TIMEOUT,
	);
});

it(
	"the feature's own worktree is not taken for another one, however its path is written",
	() => {
		const w = morning();
		accept(w, S1, w.Y);
		git(w.dir, "switch", "-q", "feat/s1");
		approveS2(w);
		const stop = run(w);
		expect(stop.told).not.toContain("is checked out in");
		expect(stop.data.asked).toContain("s2: do you accept the result?");
		expect(tip(w, "feat/s1")).toBe(w.Z);
	},
	TIMEOUT,
);
