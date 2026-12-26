// tests/odin-run-stack.test.mjs: trials that stand on each other (src/run-trial.ts,
// run-shift.ts, run-trial-end.ts). The rules behind every case: a trial is built on a
// proven trial only when each reader of that one said that its contract leaves no product
// choice open, and never more of them than `night.max_trials`; each has a branch of its
// own; and in the morning they are asked from the lowest up, where a yes keeps every proof
// and a drop takes with it what stands on it. The real `claude` is never called.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { commit, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	builds,
	DOC,
	designs,
	intentReviews,
	isThere,
	pick,
	provenOn,
	reviewsOf,
	s1Proven,
	s2Proven,
	TRIAL,
	tip,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import { atCall, nightOff, run, turn } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(400_000);
const { temp, clean } = temps("odin-run-stack-");
afterEach(clean);

const S3 = ".odin/artifacts/features/alpha/slices/03-s3.md";
const THIRD = "trial/alpha-s3";
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);

/** s1 proven at night, with s2 and s3 planned after it. */
const evening = (config) => {
	const w = waitingWorld(temp(), { later: "[s2, s3]" });
	if (config !== undefined)
		put(
			w.main,
			".odin/config.json",
			JSON.stringify({ version: 1, night: config }),
		);
	return w;
};

/** The nth call writes the contract of s3, which its readers find clear. */
const designsThird = (w, n) =>
	atCall(w, n, () => {
		w.designedOn = branchOf(w.dir);
		put(w.main, S3, sliceText({ ...DOC, contracts: ["s3-v1"] }));
		reviewsOf(w, { file: S3, slice: "s3-v1" });
		w.claude.end();
	});

const thirdProven = (w, commit, base) =>
	provenOn(w, { file: S3, slice: "s3-v1", base, commit });

/** The nth call builds s3 and proves it. */
const buildsThird = (w, n) =>
	atCall(w, n, () => {
		const base = git(w.dir, "rev-parse", "HEAD");
		thirdProven(w, commit(w.dir, "src/c.mjs", "c\n", "s3"), base);
		w.claude.end();
	});

/** The night that builds s2 on s1 and s3 on s2. */
const stack = () => {
	const w = evening();
	w.stop = run(w, [], {
		during: [
			...[designs(w, 1), builds(w, 2)],
			...[designsThird(w, 3), buildsThird(w, 4)],
		],
	});
	return { ...w, Z: tip(w, TRIAL), T: tip(w, THIRD) };
};
const morning = () => {
	const w = stack();
	nightOff(w.main);
	return w;
};
const approveThird = (w) =>
	expect(recordApproval(join(w.main, S3), ["s3-v1"], w.main).decision).toBe(
		"recorded",
	);

describe("a night with two slices planned after the one that waits", () => {
	it(
		"builds each on the one before it, and the morning asks from the lowest up",
		() => {
			const w = stack();
			expect(prompts(w)).toEqual([
				expect.stringMatching(/^\/odin:design .* s2$/),
				`/odin:implement ${w.main}/${S2}`,
				expect.stringMatching(/^\/odin:design .* s3$/),
				`/odin:implement ${w.main}/${S3}`,
			]);
			// The code that s3 is designed on is that of s2.
			expect(w.designedOn).toBe(TRIAL);
			expect(tip(w, "feat/s1")).toBe(w.Y);
			expect(git(w.main, "rev-parse", `${w.Z}^`)).toBe(w.Y);
			expect(git(w.main, "rev-parse", `${w.T}^`)).toBe(w.Z);
			const { system } = w.claude.calls()[3];
			expect(system).toContain("the contract of s2 is not approved");
			expect(system).toContain("the contract of s3 is not approved");
			expect(w.stop.data.asked).toContain("s1: do you accept the result?");

			// The morning asks from the lowest up, and a yes to each keeps its proofs.
			nightOff(w.main);
			const asked = () => run(w).data.asked;
			accept(w, S1, w.Y);
			const contract = asked();
			expect(contract).toContain("s2 is a trial of the night");
			expect(contract).toContain("built s3 on it");
			approveS2(w);
			expect(asked()).toContain("s2: do you accept the result?");
			expect(tip(w, "feat/s1")).toBe(w.Z);
			expect(isThere(w, TRIAL)).toBe(false);
			expect(tip(w, THIRD)).toBe(w.T);
			expect(accept(w, S2, w.Z).data.decision).toBe("recorded");
			expect(asked()).toContain("s3 is a trial of the night");
			approveThird(w);
			expect(asked()).toContain("s3: do you accept the result?");
			expect(tip(w, "feat/s1")).toBe(w.T);
			expect(accept(w, S3, w.T).data.decision).toBe("recorded");
			expect(prompts(w)).toHaveLength(4);
		},
		TIMEOUT,
	);
});

describe("no slice is built on a trial", () => {
	it.each([
		["a reader reports an open product choice", 1, "reported 1 open product"],
		["a reader does not say", null, "did not say whether"],
	])(
		"when %s in its contract",
		(_, openChoices, why) => {
			const w = evening();
			const review = () => {
				intentReviews(w);
				intentReviews(w, [ROLES[2]], { openChoices });
			};
			const stop = run(w, [], {
				during: [designs(w, 1, review), builds(w, 2)],
				most: 90_000,
			});
			expect(prompts(w)).toHaveLength(2);
			expect(stop.said.filter((line) => line.includes(why))).toEqual([
				expect.stringContaining("no slice is built on it"),
			]);
			expect(stop.data.asked).toContain("s1: do you accept the result?");
		},
		TIMEOUT,
	);

	it.each([
		[1, 2],
		[0, 1],
	])(
		"over night.max_trials %i",
		(max_trials, sessions) => {
			const w = evening({ max_trials });
			run(w, [], { during: [designs(w, 1), builds(w, 2)], most: 90_000 });
			expect(prompts(w)).toHaveLength(sessions);
			expect(isThere(w, THIRD)).toBe(false);
			expect(isThere(w, TRIAL)).toBe(max_trials > 0);
		},
		TIMEOUT,
	);
});

describe("the lowest of two trials", () => {
	it(
		"dropped takes the other with it",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			const { exitCode, text } = pick(w, run(w), "3. Drop the trial");
			expect(exitCode).toBe(0);
			for (const sha of [w.Z, w.T]) expect(text).toContain(sha.slice(0, 7));
			expect([TRIAL, THIRD].some((name) => isThere(w, name))).toBe(false);
			expect(branchOf(w.dir)).toBe("feat/s1");
			expect(run(w).data.asked).not.toContain("trial of the night");
		},
		TIMEOUT,
	);

	it(
		"on an s1 that changed since is put on the new one, and the other after it, one at a time",
		() => {
			const w = morning();
			git(w.dir, "switch", "-q", "feat/s1");
			w.F = commit(w.dir, "src/a.mjs", "export const a = 3;\n", "s1 again");
			s1Proven(w, w.F);
			accept(w, S1, w.F);
			approveS2(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 5) });
			const Z = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${Z}^`)).toBe(w.F);
			expect(tip(w, THIRD)).toBe(w.T);
			s2Proven(w, Z);
			expect(accept(w, S2, Z).data.decision).toBe("recorded");
			expect(run(w).data.asked).toContain("built on an old s2");
			approveThird(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 5) });
			const T = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${T}^`)).toBe(Z);
			expect(git(w.main, "show", "--name-only", "--format=", T)).toBe(
				"src/c.mjs",
			);
		},
		TIMEOUT,
	);

	it(
		"whose move was cut off after the branch moved is moved to the end by the next run",
		() => {
			const w = morning();
			accept(w, S1, w.Y);
			approveS2(w);
			git(w.main, "update-ref", "refs/heads/feat/s1", w.Z);
			expect(run(w).data.asked).toContain("s2: do you accept the result?");
			expect(isThere(w, TRIAL)).toBe(false);
			expect(tip(w, "feat/s1")).toBe(w.Z);
			expect(tip(w, THIRD)).toBe(w.T);
			expect(git(w.dir, "status", "--porcelain")).toBe("");
		},
		TIMEOUT,
	);
});
