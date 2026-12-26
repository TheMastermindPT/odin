// tests/helpers/night-fixtures.mjs: feature alpha (run-window.mjs) with slice s1 proven and
// waiting for its acceptance, s2 planned, and what the sessions and the readers of a night
// leave of s2.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { recordApproval } from "../../skills/_shared/approval.mjs";
import { contractHash } from "../../skills/_shared/test-contract.mjs";
import { openTrial } from "../../src/run-trial.ts";
import { commit, odin, passedAt, S1, S2, sliceText } from "./next-fixtures.mjs";
import {
	packetIn,
	ROLES,
	reportOf,
	reviewedAt,
	runHook,
	stopped,
} from "./review-fixtures.mjs";
import {
	answered,
	atCall,
	build,
	nightOn,
	run,
	twoWorktrees,
} from "./run-window.mjs";
import { git, put } from "./status.mjs";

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

/** The packet of the contract of s2 as it stands, and a report of each of `roles` on it,
    by the real command and the real hook. */
export const intentReviews = (w, roles, fields) =>
	reviewsOf(w, { file: S2, slice: "s2-v1" }, roles, fields);

/** The same for the contract `slice` in `file`. */
export const reviewsOf = (w, { file, slice }, roles = ROLES, fields = {}) => {
	const { envelope } = odin(w.dir, [
		...["packet", "--mode", "intent"],
		...["--slice-file", join(w.main, file), "--slice", slice],
	]);
	const { rendered, packet_sha256: sha } = envelope.data;
	const packet = packetIn(rendered, sha, "none");
	for (const role of roles) {
		const report = reportOf(role, packet, { mode: "intent", ...fields });
		const { status, stderr } = runHook(w.dir, stopped(w.dir, role, report));
		expect([status, stderr]).toEqual([0, ""]);
	}
};

/** The nth call writes the contract of s2, and `review` is what its readers said. */
export const designs = (w, n, review = () => intentReviews(w)) =>
	atCall(w, n, () => {
		put(w.main, S2, sliceText(DOC));
		review();
		w.claude.end();
	});

export const s2Text = (w) => readFileSync(join(w.main, S2), "utf-8");

/** The gates of the slice `file` with the contract `slice` pass at `commit`, on `base`, and
    its reviews are clear. */
export const provenOn = (w, { file, slice, base, commit }) => {
	const text = readFileSync(join(w.main, file), "utf-8");
	const contract = contractHash(text, slice);
	passedAt(w.main, commit, { slice, base, contract });
	reviewedAt(w.main, { slice, file, base, commit });
};

/** The same of s2, on the s1 of now. */
export const s2Proven = (w, commit) =>
	provenOn(w, { file: S2, slice: "s2-v1", base: w.F ?? w.Y, commit });

/** The nth call builds s2, proves it and has it reviewed. */
export const builds = (w, n) =>
	atCall(w, n, () => {
		s2Proven(w, commit(w.dir, "src/b.mjs", "b\n", "s2"));
		w.claude.end();
	});

/** What a night leaves that built s2 as a trial, made without its sessions: the branch by
    the run's own code, the commit and its proofs, after `review` of its contract. No call
    of the fake is counted, and the night is off. */
export const builtTrial = (root, { review = () => {}, ...options } = {}) => {
	const w = waitingWorld(root, { ...options, night: false });
	put(w.main, S2, sliceText(DOC));
	review(w);
	expect(openTrial(w.dir, "s2")).toEqual({ branch: TRIAL });
	const Z = commit(w.dir, "src/b.mjs", "b\n", "s2");
	s2Proven(w, Z);
	return { ...w, Z };
};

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
