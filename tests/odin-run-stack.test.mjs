// tests/odin-run-stack.test.mjs: trials that stand on each other (src/run-trial.ts,
// run-shift.ts, run-trial-end.ts). The rules behind every case: a trial is built on a
// proven trial only when each reader of that one said that its contract leaves no product
// choice open, and never more of them than `night.max_trials`; each has a branch of its
// own; and in the morning they are asked from the lowest up, where a yes keeps every proof
// and a drop takes with it what stands on it. What a night left before the case begins is
// made without its sessions (builtTrial). The real `claude` is never called.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { openTrial } from "../src/run-trial.ts";
import { commit, S1, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	approveS2,
	branchOf,
	builtTrial,
	DOC,
	intentReviews,
	isThere,
	pick,
	provenOn,
	reviewsOf,
	s1Proven,
	s2Proven,
	TRIAL,
	tip,
} from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import { atCall, nightOn, run, turn } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-stack-");
afterEach(clean);

const S3 = ".odin/artifacts/features/alpha/slices/03-s3.md";
const THIRD = "trial/alpha-s3";
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);
const writesThird = (w) =>
	put(w.main, S3, sliceText({ ...DOC, contracts: ["s3-v1"] }));

/** s2 is a proven trial on s1, read by its readers as `review` says; s3 is planned, and the
    night is on. */
const evening = ({ review = intentReviews, config } = {}) => {
	const w = builtTrial(temp(), { later: "[s2, s3]", review });
	if (config !== undefined)
		put(
			w.main,
			".odin/config.json",
			JSON.stringify({ version: 1, night: config }),
		);
	nightOn(w.main);
	return w;
};

/** Builds s3 on what is checked out, and proves it. */
const buildsThird = (w) => {
	const base = git(w.dir, "rev-parse", "HEAD");
	const T = commit(w.dir, "src/c.mjs", "c\n", "s3");
	provenOn(w, { file: S3, slice: "s3-v1", base, commit: T });
	return T;
};

/** The morning after a night that built s2 on s1 and s3 on s2. */
const morning = () => {
	const w = builtTrial(temp(), { later: "[s2, s3]" });
	writesThird(w);
	expect(openTrial(w.dir, "s3")).toEqual({ branch: THIRD });
	return { ...w, T: buildsThird(w) };
};
const approveThird = (w) =>
	expect(recordApproval(join(w.main, S3), ["s3-v1"], w.main).decision).toBe(
		"recorded",
	);

it(
	"the night designs and builds the next slice on a proven trial, on a branch of its own",
	() => {
		const w = evening();
		let designedOn;
		const designs = atCall(w, 1, () => {
			designedOn = branchOf(w.dir);
			writesThird(w);
			reviewsOf(w, { file: S3, slice: "s3-v1" });
			w.claude.end();
		});
		const builds = atCall(w, 2, () => {
			buildsThird(w);
			w.claude.end();
		});
		const stop = run(w, [], { during: [designs, builds] });
		expect(prompts(w)).toEqual([
			expect.stringMatching(/^\/odin:design .* s3$/),
			`/odin:implement ${w.main}/${S3}`,
		]);
		// The code that s3 is designed on is that of s2.
		expect(designedOn).toBe(TRIAL);
		expect(tip(w, "feat/s1")).toBe(w.Y);
		expect(tip(w, TRIAL)).toBe(w.Z);
		expect(git(w.main, "rev-parse", `${THIRD}^`)).toBe(w.Z);
		const { system } = w.claude.calls()[1];
		expect(system).toContain("the contract of s2 is not approved");
		expect(system).toContain("the contract of s3 is not approved");
		// What waits for the developer comes from below.
		expect(stop.data.asked).toContain("s1: do you accept the result?");
	},
	TIMEOUT,
);

it(
	"the morning asks from the lowest up, and a yes to each keeps all proofs",
	() => {
		const w = morning();
		const asked = () => run(w).data.asked;
		accept(w, S1, w.Y);
		const contract = asked();
		expect(contract).toContain("s2 is a trial of the night");
		expect(contract).toContain("built s3 on it");
		// Each sentence ends, and what a trial is stands there once.
		expect(contract).toContain(`A yes covers ${S2}. s2 is a trial`);
		expect(contract).not.toContain("Procedure #");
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
		expect(prompts(w)).toEqual([]);
	},
	TIMEOUT,
);

describe("no slice is built on a trial", () => {
	it.each([
		["a reader reports an open product choice", 1, "reported 1 open product"],
		["a reader does not say", null, "did not say whether"],
	])(
		"when %s in its contract",
		(_, openChoices, why) => {
			const review = (w) => {
				intentReviews(w);
				intentReviews(w, [ROLES[2]], { openChoices });
			};
			const w = evening({ review });
			const stop = run(w, [], { most: 60_000 });
			expect(prompts(w)).toEqual([]);
			expect(stop.said.filter((line) => line.includes(why))).toEqual([
				expect.stringContaining("no slice is built on it"),
			]);
			expect(stop.data.asked).toContain("s1: do you accept the result?");
		},
		TIMEOUT,
	);

	it.each([1, 0])(
		"over night.max_trials %i",
		(max_trials) => {
			const w = evening({ config: { max_trials } });
			run(w, [], { most: 60_000 });
			expect(prompts(w)).toEqual([]);
			expect(isThere(w, THIRD)).toBe(false);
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
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
			const Z = tip(w, "feat/s1");
			expect(git(w.main, "rev-parse", `${Z}^`)).toBe(w.F);
			expect(tip(w, THIRD)).toBe(w.T);
			s2Proven(w, Z);
			expect(accept(w, S2, Z).data.decision).toBe("recorded");
			expect(run(w).data.asked).toContain("built on an old s2");
			approveThird(w);
			run(w, ["--max-steps", "1"], { during: turn(w, 1) });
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

it(
	"the question about s1 begins with what it does, and says that the app holds the later work too",
	() => {
		const w = morning();
		const { asked } = run(w).data;
		const [{ question }] = JSON.parse(asked).questions;
		expect(question).toMatch(
			/^s1 does this: .* s1: do you accept the result\?/,
		);
		expect(question).toContain("holds the night's work on s2 and s3 too");
		expect(question).toContain("git switch feat/s1 shows s1 alone");
	},
	TIMEOUT,
);
