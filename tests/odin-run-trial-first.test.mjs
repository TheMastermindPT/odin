// tests/odin-run-trial-first.test.mjs: the first slice of a feature, built by the night
// before the developer approved its contract (src/run-trial.ts). The rules behind both cases:
// it stands on the feature's own branch, on a branch of its own, and only there; and
// approved unchanged it becomes that branch. The real `claude` is never called.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { S1, sliceText } from "./helpers/next-fixtures.mjs";
import {
	branchOf,
	isThere,
	reviewsOf,
	s1Proven,
	tip,
} from "./helpers/night-fixtures.mjs";
import {
	atCall,
	build,
	nightOff,
	nightOn,
	run,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-trial-first-");
afterEach(clean);
const FIRST = "trial/alpha-s1";

/** s1 designed and never approved; the worktree is on the feature's own branch. */
const unapproved = () => {
	const w = twoWorktrees(temp());
	const evidence = ".odin/evidence/features/alpha/slices/01-s1";
	rmSync(join(w.main, evidence), { recursive: true });
	put(w.main, S1, sliceText({ buildBranch: "", status: "in-review" }));
	git(w.dir, "switch", "-q", "-c", "feat/alpha");
	reviewsOf(w, { file: S1, slice: "parse-v1" });
	nightOn(w.main);
	w.X = git(w.dir, "rev-parse", "HEAD");
	return w;
};

it(
	"is built as a trial on the feature's branch, and approved it is that branch",
	() => {
		const w = unapproved();
		const works = atCall(w, 1, () => {
			build(w);
			s1Proven(w, git(w.dir, "rev-parse", "HEAD"));
			w.claude.end();
		});
		const stop = run(w, [], { during: [works] });
		const [call] = w.claude.calls();
		expect(call.prompt).toBe(`/odin:implement ${w.main}/${S1}`);
		expect(call.system).toMatch(/s1 is not approved: .* a trial/);
		expect(branchOf(w.dir)).toBe(FIRST);
		expect(tip(w, "feat/alpha")).toBe(w.X);
		expect(stop.data.state).toBe("approve");
		expect(stop.data.asked).toContain("s1 is a trial of the night");
		nightOff(w.main);
		recordApproval(join(w.main, S1), ["parse-v1"], w.main);
		expect(run(w).data.asked).toContain("s1: do you accept the result?");
		expect(branchOf(w.dir)).toBe("feat/alpha");
		expect(isThere(w, FIRST)).toBe(false);
		expect(tip(w, "feat/alpha")).not.toBe(w.X);
	},
	TIMEOUT,
);

it(
	"is not built from a branch that is not the feature's",
	() => {
		const w = unapproved();
		git(w.dir, "switch", "-q", "feat/s1");
		const elsewhere = { buildBranch: "feat/s1", status: "in-review" };
		put(w.main, S1, sliceText(elsewhere));
		const stop = run(w, [], { most: 30_000 });
		expect(w.claude.calls()).toEqual([]);
		expect(stop.said.join("\n")).toContain("cannot be built as a trial");
	},
	TIMEOUT,
);
