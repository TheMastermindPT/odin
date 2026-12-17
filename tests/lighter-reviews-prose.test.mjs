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
