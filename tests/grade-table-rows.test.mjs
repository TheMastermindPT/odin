// grade-table-rows.test.mjs — the eval grader's table-row checks (evals/harness/
// table-rows.mjs): recall that needs a location and an anchor in one findings row, a
// restraint cap on matching rows, and rows of one severity that must cite a real
// path:line. The evals/public situation-sweep cases grade with them.

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { findingRows, gradeTableRows } from "../evals/harness/table-rows.mjs";
import { citesIn } from "../skills/_shared/citation-grammar.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "odin-table-rows-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const repo = join(tmp, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
writeFileSync(join(repo, "src/handoff.mjs"), "a\nb\nc\nd\ne\n");
const deps = {
	cites: citesIn,
	resolve: (tok) =>
		existsSync(join(repo, tok)) ? tok.replace(/\\/g, "/") : null,
	lineCount: (rel) => readFileSync(join(repo, rel), "utf-8").split("\n").length,
};
const HEAD =
	"| plan-loc | codebase-loc | severity | dimension | finding | recommendation |\n| --- | --- | --- | --- | --- | --- |";
const table = (...rows) => `notes\n\n${HEAD}\n${rows.join("\n")}\n`;
const row = (loc, severity, finding) =>
	`| s2 (omitted situation) | ${loc} | ${severity} | verification-coverage | ${finding} | fix |`;

describe("table-rows grader", () => {
	it("reads only the six-column body rows, never the header or separator", () => {
		const rows = findingRows(table(row("src/handoff.mjs:3", "blocker", "x")));
		expect(rows).toHaveLength(1);
		expect(rows[0].cells[2]).toBe("blocker");
	});

	it("recall needs the location and the anchor in the same row", () => {
		const spec = {
			recall: [
				{
					id: "a",
					cites: [{ path: "src/handoff.mjs", line: 3, radius: 1 }],
					anchor: "handoff",
				},
			],
		};
		const grade = (body) =>
			gradeTableRows(spec, findingRows(body), deps, true)[0].passed;
		expect(
			grade(table(row("src/handoff.mjs:4", "blocker", "pending handoff"))),
		).toBe(true);
		expect(grade(table(row("src/handoff.mjs:4", "blocker", "no anchor")))).toBe(
			false,
		);
		expect(
			grade(
				table(row("src/handoff.mjs:4", "blocker", "see src/handoff.mjs:3")),
			),
		).toBe(false);
		expect(
			grade(table(row("src/handoff.mjs:5", "blocker", "handoff, far line"))),
		).toBe(false);
		expect(
			grade(
				table(
					row("src/handoff.mjs:3", "blocker", "no anchor here"),
					row("<n/a>", "concern", "handoff"),
				),
			),
		).toBe(false);
	});

	it("W4c: recall anchors are whole tokens, case-sensitive, in the row that cites the place", () => {
		const spec = (extra) => ({
			recall: [
				{
					id: "k",
					cites: [{ path: "src/handoff.mjs", line: 3, radius: 1 }],
					...extra,
				},
			],
		});
		const grade = (extra, ...rows) =>
			gradeTableRows(spec(extra), findingRows(table(...rows)), deps, true)[0];
		const anchors = { anchors: ["pendingHandoff", "0.001"] };
		expect(
			grade(
				anchors,
				row("src/handoff.mjs:3", "blocker", "pendingHandoff leaks"),
			).passed,
		).toBe(true);
		expect(
			grade(anchors, row("src/handoff.mjs:3", "blocker", "cap 0.001 is lost"))
				.passed,
		).toBe(true);
		expect(
			grade(
				anchors,
				row("src/handoff.mjs:3", "blocker", "pendinghandoff leaks"),
			).passed,
		).toBe(false);
		expect(
			grade(
				anchors,
				row("src/handoff.mjs:3", "blocker", "pendingHandoffs leak"),
			).passed,
		).toBe(false);
		expect(
			grade(anchors, row("src/handoff.mjs:3", "blocker", "cap 0.0015 is lost"))
				.passed,
		).toBe(false);
		expect(
			grade(
				anchors,
				row("src/handoff.mjs:3", "blocker", "vague"),
				row("src/other.mjs:3", "blocker", "pendingHandoff leaks"),
			).passed,
		).toBe(false);
		const loose = grade({}, row("src/handoff.mjs:3", "blocker", "vague"));
		expect(loose.passed).toBe(true);
		expect(loose.recall).toBe("location-only");
		expect(loose.evidence).toMatch(/recall: location-only/);
		expect(
			grade(
				{ anchor: "handoff" },
				row("src/handoff.mjs:3", "blocker", "handoff"),
			).recall,
		).toBe("anchored");
	});

	it("restraint caps the matching rows and earns nothing on an incomplete review", () => {
		const spec = {
			max: [
				{
					id: "r",
					severity: "blocker",
					match: "\\(omitted situation\\)",
					max: 0,
				},
			],
		};
		const clean = findingRows(table(row("src/handoff.mjs:2", "concern", "x")));
		const flagged = findingRows(
			table(row("src/handoff.mjs:2", "blocker", "x")),
		);
		expect(gradeTableRows(spec, clean, deps, true)[0].passed).toBe(true);
		expect(gradeTableRows(spec, flagged, deps, true)[0].passed).toBe(false);
		expect(gradeTableRows(spec, clean, deps, false)[0].passed).toBe(false);
	});

	it("every row of the named severity cites a real path:line in codebase-loc", () => {
		const spec = { cited: [{ id: "c", severity: "concern" }] };
		const grade = (...rows) =>
			gradeTableRows(spec, findingRows(table(...rows)), deps, true)[0].passed;
		expect(grade(row("src/handoff.mjs:2", "concern", "x"))).toBe(true);
		expect(grade(row("src/handoff.mjs:99", "concern", "x"))).toBe(false);
		expect(grade(row("src/handoff.mjs:0", "concern", "x"))).toBe(false);
		expect(grade(row("src/missing.mjs:1", "concern", "x"))).toBe(false);
		expect(grade(row("<n/a>", "concern", "x"))).toBe(false);
		expect(grade(row("<n/a>", "suggestion", "x"))).toBe(true);
	});

	it("grade-artifact runs the table_rows checks from a case", () => {
		const artifact = join(tmp, "out.md");
		writeFileSync(
			artifact,
			table(row("src/handoff.mjs:3", "blocker", "pending handoff")),
		);
		const casePath = join(tmp, "case.json");
		writeFileSync(
			casePath,
			JSON.stringify({
				id: "T",
				checks: {
					table_rows: {
						recall: [
							{
								id: "a",
								cites: [{ path: "src/handoff.mjs", line: 3 }],
								anchor: "handoff",
							},
						],
						max: [{ id: "r", severity: "blocker", max: 0 }],
					},
				},
			}),
		);
		const outPath = join(tmp, "grading.json");
		try {
			execFileSync(
				process.execPath,
				[
					join(ROOT, "evals/harness/grade-artifact.mjs"),
					"--artifact",
					artifact,
					"--repo",
					repo,
					"--case",
					casePath,
					"--out",
					outPath,
				],
				{ encoding: "utf-8" },
			);
		} catch {
			/* a FAIL exits non-zero; grading.json is still written */
		}
		const { expectations } = JSON.parse(readFileSync(outPath, "utf-8"));
		const byId = (id) => expectations.find((e) => e.text.includes(id));
		expect(byId("table recall a").passed).toBe(true);
		expect(byId("table restraint r").passed).toBe(false);
	});
});
