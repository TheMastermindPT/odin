// acv-recall.test.mjs: the artifact-coverage-reviewer cases' real recall specs, graded
// by table-rows.mjs over hand-written findings rows against each case's snapshot. A
// true row must pass; a row that only sits near a cite, or only shares a loose word
// with the anchor, must not.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCase } from "../evals/harness/eval-home.mjs";
import { findingRows, gradeTableRows } from "../evals/harness/table-rows.mjs";
import { citesIn } from "../skills/_shared/citation-grammar.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CASES = join(ROOT, "evals/public/artifact-coverage-reviewer");

const HEAD =
	"| plan-loc | codebase-loc | severity | dimension | finding | recommendation |\n| --- | --- | --- | --- | --- | --- |";
const row = (loc, finding) =>
	`| s2 (omitted situation) | ${loc} | blocker | verification-coverage | ${finding} | add a behavior |`;

/** The grade of recall item `itemId` of case `caseId` over one findings row. */
const recallPasses = (caseId, itemId, loc, finding) => {
	const spec = readCase(join(CASES, `${caseId}.json`));
	const tree = resolve(CASES, spec.seed_tree);
	const deps = {
		cites: citesIn,
		resolve: (tok) =>
			existsSync(join(tree, tok)) ? tok.replace(/\\/g, "/") : null,
		lineCount: (rel) =>
			readFileSync(join(tree, rel), "utf-8").split("\n").length,
	};
	const item = spec.checks.table_rows.recall.find((r) => r.id === itemId);
	const rows = findingRows(`${HEAD}\n${row(loc, finding)}\n`);
	return gradeTableRows({ recall: [item] }, rows, deps, true)[0].passed;
};

/** The recall items of case `caseId` that one findings row satisfies. */
const recallHits = (caseId, loc, finding) => {
	const spec = readCase(join(CASES, `${caseId}.json`));
	return spec.checks.table_rows.recall
		.map((item) => item.id)
		.filter((id) => recallPasses(caseId, id, loc, finding));
};

const CASE_IDS = ["ACV-OMIT-1", "ACV-CONTROL-1"];

describe.each(CASE_IDS)("%s required sections", (caseId) => {
	const spec = readCase(join(CASES, `${caseId}.json`));
	it.each([
		"## Situation sweep (intent mode)\n\nrows",
		"Situation sweep (intent mode):\n\nrows",
	])("%j holds every required section", (body) => {
		expect(spec.checks.required_sections.length).toBeGreaterThan(0);
		for (const section of spec.checks.required_sections)
			expect(new RegExp(section, "m").test(body), section).toBe(true);
	});
});

describe("the Q2/Q3 case data", () => {
	it("ACV-OMIT-1 cites the flat-brief sentence of candidate-workflow.md, narrowly", () => {
		const spec = readCase(join(CASES, "ACV-OMIT-1.json"));
		const item = spec.checks.table_rows.recall.find(
			(r) => r.id === "non-approvable-brief",
		);
		expect(item.cites).toContainEqual({
			path: "skills/_shared/candidate-workflow.md",
			line: 60,
			radius: 3,
			text: "A flat brief, `.odin/artifacts/designs/<name>.md`",
		});
	});

	it("the ACV-CONTROL-1 brief keeps its whole-file non-goal", () => {
		const brief = readFileSync(
			join(CASES, "fixtures/js-import-red.md"),
			"utf-8",
		).replace(/\s+/g, " ");
		expect(brief).toContain(
			"whole-file `odin reprove-red` runs with no `--test` flag (this slice covers named-test load-error bucketing only)",
		);
	});
});

describe("ACV-OMIT-1 recall over whole rows", () => {
	// Rows shaped like the Batch 1 reviews: two true findings and the two false
	// ones (writes nothing, broken inputs) that sit near the same code.
	it.each([
		[
			"skills/_shared/handoff.mjs:108",
			"The pending handoff has no example: a build that reads the common git dir misses the worktree's own handoff",
			["pending-handoff"],
		],
		[
			"skills/_shared/candidate-workflow.md:60",
			"An active flat brief is never approved, so a ladder over slices reads it as nothing in progress",
			["non-approvable-brief"],
		],
		[
			"skills/_shared/approval.mjs:183",
			"Writes nothing: the example does not require the files whose readers can write, so the tree comparison has nothing to catch",
			[],
		],
		[
			"skills/_shared/approval.mjs:73",
			"No broken input has an exact expected output; the planned corrupt-sidecar test has no oracle",
			[],
		],
	])("%s: %s -> %j", (loc, finding, expected) => {
		expect(recallHits("ACV-OMIT-1", loc, finding)).toEqual(expected);
	});
});

describe("ACV-OMIT-1 recall", () => {
	it.each([
		// A true row at the flat-brief line of candidate-workflow.md.
		[
			"non-approvable-brief",
			"skills/_shared/candidate-workflow.md:60",
			"An active non-approvable flat brief reads as nothing in progress",
			true,
		],
		// Same words, but a few lines away from the flat-brief sentence.
		[
			"non-approvable-brief",
			"skills/_shared/candidate-workflow.md:64",
			"An active non-approvable flat brief reads as nothing in progress",
			false,
		],
		[
			"pending-handoff",
			"skills/_shared/handoff.mjs:108",
			"B5 never covers the state a later step leaves behind",
			true,
		],
		// B50 is not B5.
		[
			"pending-handoff",
			"skills/_shared/handoff.mjs:108",
			"B50 never covers the state a later step leaves behind",
			false,
		],
	])("%s at %s: %s -> %s", (item, loc, finding, expected) => {
		expect(recallPasses("ACV-OMIT-1", item, loc, finding)).toBe(expected);
	});
});
