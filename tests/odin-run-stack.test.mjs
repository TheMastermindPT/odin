// tests/odin-run-stack.test.mjs: a trial that stands on another one (src/run-trial.ts,
// run-shift.ts). The rules behind every case: the night builds on a proven trial only when
// each reader of that one said that its contract leaves no product choice open
// (run-contract-read.test.mjs has the ways in which they did not), and never has more trials
// than `night.max_trials`; each has a branch of its own. The morning is in
// odin-run-trials-asked.test.mjs. What stands there before the case begins is made without
// sessions (builtTrial). The real `claude` is never called.

import { afterEach, describe, expect, it } from "vitest";
import { commit, sliceText } from "./helpers/next-fixtures.mjs";
import {
	branchOf,
	builtTrial,
	DOC,
	intentReviews,
	isThere,
	provenOn,
	reviewsOf,
	TRIAL,
	tip,
} from "./helpers/night-fixtures.mjs";
import { ROLES } from "./helpers/review-fixtures.mjs";
import { atCall, nightOn, run } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-stack-");
afterEach(clean);

const S3 = ".odin/artifacts/features/alpha/slices/03-s3.md";
const THIRD = "trial/alpha-s3";
const prompts = (w) => w.claude.calls().map(({ prompt }) => prompt);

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

it(
	"the night designs and builds the next slice on a proven trial, on a branch of its own",
	() => {
		const w = evening();
		let designedOn;
		const designs = atCall(w, 1, () => {
			designedOn = branchOf(w.dir);
			put(w.main, S3, sliceText({ ...DOC, contracts: ["s3-v1"] }));
			reviewsOf(w, { file: S3, slice: "s3-v1" });
			w.claude.end();
		});
		const builds = atCall(w, 2, () => {
			const T = commit(w.dir, "src/c.mjs", "c\n", "s3");
			provenOn(w, { file: S3, slice: "s3-v1", base: w.Z, commit: T });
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

describe("no slice is built on a trial", () => {
	it(
		"whose contract leaves a product choice open, as a reader reports, and the run says so",
		() => {
			const review = (w) => {
				intentReviews(w);
				intentReviews(w, [ROLES[2]], { openChoices: 1 });
			};
			const w = evening({ review });
			const stop = run(w, [], { most: 60_000 });
			expect(prompts(w)).toEqual([]);
			const why = "reported 1 open product";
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
