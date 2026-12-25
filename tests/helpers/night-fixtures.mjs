// tests/helpers/night-fixtures.mjs: feature alpha (run-window.mjs) with slice s1 proven and
// waiting for its acceptance, s2 planned, and what the sessions and the readers of a night
// leave of s2.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import { recordApproval } from "../../skills/_shared/approval.mjs";
import { reviewShard } from "../../skills/_shared/review-record.mjs";
import { contractHash } from "../../skills/_shared/test-contract.mjs";
import { commit, odin, passedAt, S1, S2, sliceText } from "./next-fixtures.mjs";
import { ROLES, reviewedAt } from "./review-fixtures.mjs";
import {
	answered,
	atCall,
	build,
	nightOn,
	run,
	twoWorktrees,
} from "./run-window.mjs";
import { commonDirOf, git, put } from "./status.mjs";

export const TRIAL = "trial/alpha-s2";
export const DOC = {
	contracts: ["s2-v1"],
	buildBranch: "",
	status: "in-review",
};

/** The gates of s1 pass at `commit` and its reviews are clear. */
export const s1Proven = (w, commit) => {
	passedAt(w.main, commit, { base: w.X });
	reviewedAt(w.main, { slice: "parse-v1", file: S1, base: w.X, commit });
};

/** Slice s1 proven, with clear reviews, not accepted; s2 is planned; the night is on
    unless `night` is false. */
export const waitingWorld = (root, { night = true, later = "[s2]" } = {}) => {
	const w = twoWorktrees(root, { intent: { later } });
	build(w);
	const Y = git(w.dir, "rev-parse", "HEAD");
	const X = git(w.main, "rev-parse", "HEAD");
	s1Proven({ ...w, X }, Y);
	if (night) nightOn(w.main);
	return { ...w, X, Y };
};

/** What the hook keeps of a review of the contract of s2, by each of `roles`. */
export const intentReviews = (w, roles = ROLES, fields = {}) => {
	const file = reviewShard(commonDirOf(w.dir), w.dir);
	mkdirSync(dirname(file), { recursive: true });
	for (const role of roles)
		appendFileSync(
			file,
			`${JSON.stringify({
				...{ schema: 1, at: new Date().toISOString(), kind: "review", role },
				...{ agent_id: role, via: "stop", packet_sha256: null, mode: "intent" },
				...{ candidate: null, read: "unknown-packet", result: "read" },
				...{ doubt: null, inspection: "complete", blockers: 0, concerns: 1 },
				...{ suggestions: 0, needs_run: 0, ...fields },
			})}\n`,
		);
};

/** The nth call writes the contract of s2, and `review` is what its readers said. */
export const designs = (w, n, review = () => intentReviews(w)) =>
	atCall(w, n, () => {
		put(w.main, S2, sliceText(DOC));
		review();
		w.claude.end();
	});

export const s2Text = (w) => readFileSync(join(w.main, S2), "utf-8");

/** The nth call builds s2, proves it and has it reviewed. */
export const builds = (w, n) =>
	atCall(w, n, () => {
		const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
		const contract = contractHash(s2Text(w), "s2-v1");
		passedAt(w.main, Z, { slice: "s2-v1", base: w.Y, contract });
		reviewedAt(w.main, { slice: "s2-v1", file: S2, base: w.Y, commit: Z });
		w.claude.end();
	});

/** The night that designs s2 and builds it as a trial, and its commit. */
export const trialNight = (root) => {
	const w = waitingWorld(root);
	const stop = run(w, [], { during: [designs(w, 1), builds(w, 2)] });
	return { ...w, stop, Z: git(w.dir, "rev-parse", "HEAD") };
};

export const branchOf = (dir) => git(dir, "branch", "--show-current");
export const tip = (w, branch) => git(w.main, "rev-parse", branch);
export const isThere = (w, branch) =>
	git(w.main, "branch", "--list", branch) !== "";

export const approveS2 = (w) =>
	expect(recordApproval(join(w.main, S2), ["s2-v1"], w.main).decision).toBe(
		"recorded",
	);
export const accept = (w, file, sha) =>
	odin(w.main, ["accept", file, "--commit", sha]).envelope;

/** The developer picks `label` in the window for the question of `stop`, and the window
    gives it as `given`. */
export const pick = (w, { data }, label, given = label) => {
	answered(w.dir, "window", data.asked, label);
	return run(w, [`--answer-to=${data.id}`, `--answer=${given}`]);
};
