// lighter-reviews-prose.test.mjs: prompt regressions for the cheaper review rules. They
// inspect the shared workflow, dispatch and agent files; they do not test agent
// compliance.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel) =>
	readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8")
		.replace(/\r\n/g, "\n")
		.replace(/\s+/g, " ");

const WORKFLOW = "skills/_shared/candidate-workflow.md";
const DISPATCH = "skills/_shared/artifact-review-dispatch.md";
const COVERAGE = "agents/artifact-coverage-reviewer.md";

describe("candidate rounds run slice-verifier only when odin drift says so", () => {
	it("the Slice Loop runs the verifier on drift exit 1 or 2 and skips it only on exit 0", () => {
		const text = read(WORKFLOW);
		expect(text).toContain(
			"`odin drift --slice-file <path> --base <base> --candidate <candidate>`",
		);
		expect(text).toContain(
			"Exit 1 (`verifier: run`) or exit 2 (broken: it cannot decide) means run it; only exit 0 (`verifier: skip`) skips it.",
		);
		expect(text).toContain("`drift-<round>.json`");
	});

	it("the Lanes table keeps the verifier at intent and gates it at candidate", () => {
		expect(read(WORKFLOW)).toContain(
			"| slice-verifier | yes | intent: yes; candidate: when `odin drift` says run |",
		);
	});

	it("the dispatch names when the verifier is mandatory in a normal-lane candidate round", () => {
		expect(read(DISPATCH)).toContain(
			"In a normal-lane candidate round it is mandatory only when `odin drift` says run or cannot decide",
		);
	});

	it("the coverage reviewer checks base guarantees and predecessor joins at the candidate", () => {
		const text = read(COVERAGE);
		expect(text).toContain("**Composition (candidate mode).**");
		expect(text).toContain("Base guarantees:");
		expect(text).toContain("Predecessor joins:");
	});
});

const CODE = "agents/artifact-code-reviewer.md";

describe("round 2 and later give the code reviewer a fix packet", () => {
	it("the dispatch keeps round 1 blind and names the one exception to the no-prior-reports rule", () => {
		const text = read(DISPATCH);
		expect(text).toContain(
			"The one exception is the code reviewer's fix packet in round 2 or later of a stage",
		);
		expect(text).toContain(
			"Round 1 of every stage (intent and candidate) sends the full packet to every reviewer.",
		);
		expect(text).toContain("`odin fix-packet --mode <mode> --full <that file>");
		expect(text).toContain(
			"artifact-coverage-reviewer, and slice-verifier when it runs, still get the full packet.",
		);
		expect(text).toContain(
			"When it answers `full`, or is broken (exit 2), every reviewer gets the full packet.",
		);
		expect(text).toContain("`fix-packet-<mode>-<round>.json`");
		expect(text).toContain(
			"with no prior review rows passed in, except the code reviewer's fix packet",
		);
	});

	it("the code reviewer reads the fix first and the prior findings last", () => {
		const text = read(CODE);
		expect(text).toContain(
			"Read the patch and its callers first and write your hypotheses about what the fix breaks.",
		);
		expect(text).toContain("Read the prior findings last");
	});
});
