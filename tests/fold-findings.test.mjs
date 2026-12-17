// fold-findings.test.mjs: fold-findings.mjs groups the rows of a merged review table
// that two reviewers raised about the same thing (the same file within 10 lines, or the
// same behavior or decision id), so the developer triages each group once. Every row
// stays in the output, and each group names every source that raised it.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { foldTable } from "../skills/_shared/fold-findings.mjs";

const SCRIPT = fileURLToPath(
	new URL("../skills/_shared/fold-findings.mjs", import.meta.url),
);

const HEADER =
	"| source | plan-loc | codebase-loc | severity | dimension | finding | recommendation | resolution |\n| --- | --- | --- | --- | --- | --- | --- | --- |";

const row = ([source, plan, loc, finding], severity = "concern") =>
	`| ${source} | ${plan} | ${loc} | ${severity} | d | ${finding} | r | |`;

const table = (...rows) =>
	`## Plan Review (candidate 1)\n\n${HEADER}\n${rows.join("\n")}\n`;

describe("foldTable", () => {
	it("folds rows of two sources on the same file within 10 lines and keeps both", () => {
		const out = foldTable(
			table(
				row(["code", "s1", "`src/a.ts:10`", "ROW-ONE"]),
				row(["coverage", "s1", "`src/a.ts:18-20`", "ROW-TWO"]),
				row(["code", "s1", "`src/b.ts:3`", "ROW-THREE"]),
			),
		);
		expect(out.rows).toBe(3);
		expect(out.groups).toBe(2);
		expect(out.folded).toBe(1);
		const lines = out.text.split("\n").filter((l) => l.startsWith("| G"));
		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatch(/^\| G1 \(code, coverage\) \| code \|.*ROW-ONE/);
		expect(lines[1]).toMatch(
			/^\| G1 \(code, coverage\) \| coverage \|.*ROW-TWO/,
		);
		expect(lines[2]).toMatch(/^\| G2 \(code\) \| code \|.*ROW-THREE/);
		expect(out.text).toContain(
			"| group | source | plan-loc | codebase-loc | severity |",
		);
	});

	it("keeps rows apart when their lines are more than 10 apart", () => {
		const out = foldTable(
			table(
				row(["code", "s1", "`src/a.ts:10`", "ROW-ONE"]),
				row(["coverage", "s1", "`src/a.ts:40`", "ROW-TWO"]),
			),
		);
		expect(out.groups).toBe(2);
		expect(out.folded).toBe(0);
	});

	it("folds rows of two sources that name the same behavior id, wherever they point", () => {
		const out = foldTable(
			table(
				row(["verifier", "s1 B3", "`src/a.ts:10`", "ROW-ONE"]),
				row(["code", "s1 B3 example 2", "`src/z.ts:90`", "ROW-TWO"]),
			),
		);
		expect(out.groups).toBe(1);
		expect(out.text).toContain("| G1 (code, verifier) |");
	});

	it("never folds two rows of one source: a reviewer does not repeat itself", () => {
		const out = foldTable(
			table(
				row(["code", "s1 B3", "`src/a.ts:10`", "ROW-ONE"]),
				row(["code", "s1 B3", "`src/a.ts:12`", "ROW-TWO"]),
			),
		);
		expect(out.groups).toBe(2);
	});

	it("puts a folded group at its most severe row's place", () => {
		const out = foldTable(
			table(
				row(["code", "s1", "`src/b.ts:1`", "ROW-B"], "concern"),
				row(["code", "s1", "`src/a.ts:10`", "ROW-A1"], "suggestion"),
				row(["coverage", "s1", "`src/a.ts:11`", "ROW-A2"], "blocker"),
			),
		);
		const lines = out.text.split("\n").filter((l) => l.startsWith("| G"));
		expect(lines.map((l) => /ROW-\w+/.exec(l)?.[0])).toEqual([
			"ROW-A1",
			"ROW-A2",
			"ROW-B",
		]);
	});
});

describe("fold-findings.mjs CLI", () => {
	const dirs = [];
	afterEach(() => {
		for (const dir of dirs.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});
	const file = (text) => {
		const dir = mkdtempSync(join(tmpdir(), "fold-findings-"));
		dirs.push(dir);
		const path = join(dir, "review-1.md");
		writeFileSync(path, text);
		return path;
	};
	const run = (...args) =>
		spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

	it("prints the folded table and a summary line", () => {
		const res = run(
			file(
				table(
					row(["code", "s1", "`src/a.ts:10`", "ROW-ONE"]),
					row(["coverage", "s1", "`src/a.ts:12`", "ROW-TWO"]),
				),
			),
		);
		expect(res.status).toBe(0);
		expect(res.stdout).toMatch(
			/^fold-findings: 2 rows, 1 groups, 1 rows folded\n/,
		);
		expect(res.stdout).toContain("| G1 (code, coverage) |");
	});

	it("is broken, never an empty fold, when no table has a source column", () => {
		const res = run(file("# Review\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n"));
		expect(res.status).toBe(2);
		expect(res.stdout).toBe("");
		expect(res.stderr).toMatch(
			/^fold-findings: broken: no review table with a source column/,
		);
	});

	it("is broken when a row has the wrong number of cells", () => {
		const res = run(
			file(
				`${table(row(["code", "s1", "`src/a.ts:1`", "X"]))}| code | short |\n`,
			),
		);
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/^fold-findings: broken: .*cells/);
	});
});
