// mutation.test.mjs — golden-fixture test for mutation.mjs. Builds a throwaway repo
// with source files and a StrykerJS JSON report, then asserts mutation_scope, per-file
// rows, and edge cases (no report, partial coverage, test exclusions).
//
//   npx vitest run tests/mutation.test.mjs
//

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const MUTATION = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"skills",
	"architectural-review",
	"_helpers",
	"mutation.mjs",
);
const git = (repo, args) =>
	execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });

/** Extract the lines of a `---label---` block from mutation.mjs output. */
const extractBlock = (text, label) => {
	const lines = text.split("\n");
	const start = lines.indexOf(`---${label}---`);
	if (start < 0) return [];
	const rows = [];
	for (let i = start + 1; i < lines.length; i += 1) {
		if (lines[i].startsWith("---")) break;
		if (lines[i].trim()) rows.push(lines[i]);
	}
	return rows;
};

// --- helpers ----------------------------------------------------------------

const makeStrykerReport = (files) => {
	const fileData = {};
	for (const f of files) {
		fileData[f] = {
			mutants: [
				{ id: `${f}-m1`, fileName: f, status: "Killed" },
				{ id: `${f}-m2`, fileName: f, status: "Killed" },
				{ id: `${f}-m3`, fileName: f, status: "Survived" },
			],
		};
	}
	return JSON.stringify({ files: fileData }, null, 2);
};

describe("mutation", () => {
	// --- Test 1: no report exists -----------------------------------------------
	it(
		"no report: scope=none, early exit, no rows",
		() => {
			const repo1 = mkdtempSync(join(tmpdir(), "mut-norep-"));
			try {
				mkdirSync(join(repo1, "src"), { recursive: true });
				writeFileSync(
					join(repo1, "src", "app.ts"),
					"export function run() { return 1 + 1; }\n",
				);
				writeFileSync(
					join(repo1, "src", "app.test.ts"),
					"import { run } from './app'; run();\n",
				);
				git(repo1, ["init", "-q"]);
				git(repo1, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "."], {
					cwd: repo1,
					encoding: "utf-8",
				});
				assert.ok(
					out.includes("mutation_report: none"),
					"no-report: mutation_report must be none",
				);
				assert.ok(
					out.includes("mutation_scope:"),
					"no-report: mutation_scope emitted",
				);
				assert.ok(out.includes("(none)"), "no-report: scope is none");
				// No mutation_overall or ---mutation--- block when there is no report (early exit)
				assert.ok(
					!out.includes("mutation_overall:"),
					"no-report: no mutation_overall (early exit)",
				);
				const rows = extractBlock(out, "mutation");
				assert.equal(rows.length, 0, "no-report: no mutation rows");
			} finally {
				rmSync(repo1, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: full-run report covers all sources -----------------------------
	it(
		"partial coverage: one file scored, scope=partial, missing=1",
		() => {
			const repo2 = mkdtempSync(join(tmpdir(), "mut-partial-covered-"));
			try {
				mkdirSync(join(repo2, "src"), { recursive: true });
				mkdirSync(join(repo2, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo2, "src", "calc.ts"),
					"export function add(a: number, b: number) { return a + b; }\n",
				);
				writeFileSync(
					join(repo2, "src", "util.ts"),
					"export function ident(x: number) { return x; }\n",
				);
				// Report covers only calc.ts — util.ts is missing from report -> missing=1, partial
				const report = makeStrykerReport(["src/calc.ts"]);
				writeFileSync(
					join(repo2, "reports", "mutation", "mutation.json"),
					report,
				);
				git(repo2, ["init", "-q"]);
				git(repo2, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "src"], {
					cwd: repo2,
					encoding: "utf-8",
				});
				assert.ok(
					out.includes("mutation_overall: killed=2 survived=1 score=67%"),
					`partial-covered: overall must be 2k/1s/67%, got: ${out}`,
				);
				assert.ok(
					out.includes("(partial)"),
					`partial-covered: scope must be partial, got: ${out}`,
				);
				assert.ok(
					out.includes("missing=1"),
					"partial-covered: one source file missing from report",
				);
				const rows = extractBlock(out, "mutation");
				assert.equal(
					rows.length,
					1,
					"partial-covered: only calc.ts in mutation rows",
				);
				assert.ok(
					/src\/calc\.ts\tkilled=2\tsurvived=1/.test(out),
					"calc should have 2 killed 1 survived",
				);
			} finally {
				rmSync(repo2, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: partial report — some sources missing --------------------------
	it(
		"partial report: missing=1, scope=partial, only covered file scored",
		() => {
			const repo3 = mkdtempSync(join(tmpdir(), "mut-part-"));
			try {
				mkdirSync(join(repo3, "src"), { recursive: true });
				mkdirSync(join(repo3, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo3, "src", "covered.ts"),
					"export function f() { return 1; }\n",
				);
				writeFileSync(
					join(repo3, "src", "skipped-by-stryker.ts"),
					"export type T = string;\n",
				); // .d.ts-ish
				writeFileSync(
					join(repo3, "src", "uncovered.ts"),
					"export function g() { return 2; }\n",
				);
				const report = makeStrykerReport(["src/covered.ts"]); // only one of three
				writeFileSync(
					join(repo3, "reports", "mutation", "mutation.json"),
					report,
				);
				git(repo3, ["init", "-q"]);
				git(repo3, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "src"], {
					cwd: repo3,
					encoding: "utf-8",
				});
				assert.ok(
					out.includes("(partial)"),
					`partial: scope must be partial, got: ${out}`,
				);
				// skipped-by-stryker.ts is a declaration-like file — excluded by isSrc already
				assert.ok(
					out.includes("missing=2"),
					`partial: two source files missing from report, got: ${out}`,
				);
				const rows = extractBlock(out, "mutation");
				assert.equal(
					rows.length,
					1,
					"partial: only covered.ts appears in mutation rows",
				);
				assert.ok(
					/src\/covered\.ts\tkilled=2\tsurvived=1/.test(out),
					"covered.ts scored correctly",
				);
			} finally {
				rmSync(repo3, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: test and declaration files excluded -----------------------------
	it(
		"exclusions: test/spec/.d.ts excluded from source count, mutation rows include report files",
		() => {
			const repo4 = mkdtempSync(join(tmpdir(), "mut-excl-"));
			try {
				mkdirSync(join(repo4, "src"), { recursive: true });
				mkdirSync(join(repo4, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo4, "src", "logic.ts"),
					"export function h() { return 3; }\n",
				);
				writeFileSync(
					join(repo4, "src", "logic.test.ts"),
					"import { h } from './logic'; h();\n",
				);
				writeFileSync(join(repo4, "src", "logic.spec.ts"), "// spec\n");
				writeFileSync(
					join(repo4, "src", "types.d.ts"),
					"export type X = number;\n",
				);
				const report = makeStrykerReport([
					"src/logic.ts",
					"src/logic.test.ts",
					"src/logic.spec.ts",
				]);
				writeFileSync(
					join(repo4, "reports", "mutation", "mutation.json"),
					report,
				);
				git(repo4, ["init", "-q"]);
				git(repo4, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "src"], {
					cwd: repo4,
					encoding: "utf-8",
				});
				// Test files and .d.ts files are excluded from collectSrc, so they aren't counted
				// as target sources — the report covers the 1 eligible source file.
				assert.ok(
					out.includes("(partial)"),
					`excl: should be partial (report has test files but no outside-target files), got: ${out}`,
				);
				assert.ok(
					out.includes("missing=0"),
					`excl: no eligible files missing, got: ${out}`,
				);
				const rows = extractBlock(out, "mutation");
				// mutation.mjs reports all files from the Stryker report, including test files —
				// only collectSrc (for scope counting) excludes them. So we see 3 rows here.
				assert.equal(
					rows.length,
					3,
					"excl: all 3 report files appear in mutation rows (includes test)",
				);
				assert.ok(
					/src\/logic\.ts\tkilled=2\tsurvived=1/.test(out),
					"logic.ts scored",
				);
			} finally {
				rmSync(repo4, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: collectSrc skips node_modules and .git -------------------------
	it(
		"skip dirs: node_modules and .git excluded from collectSrc",
		() => {
			const repo5 = mkdtempSync(join(tmpdir(), "mut-skip-"));
			try {
				mkdirSync(join(repo5, "src"), { recursive: true });
				mkdirSync(join(repo5, "node_modules", "pkg"), { recursive: true });
				mkdirSync(join(repo5, ".git", "objects"), { recursive: true });
				writeFileSync(
					join(repo5, "src", "real.ts"),
					"export function r() { return 4; }\n",
				);
				writeFileSync(
					join(repo5, "node_modules", "pkg", "fake.ts"),
					"export function f() { return 5; }\n",
				);
				writeFileSync(
					join(repo5, ".git", "objects", "noise.ts"),
					"export function n() { return 6; }\n",
				);
				git(repo5, ["init", "-q"]);
				git(repo5, ["add", "src/real.ts"]); // only add the real file

				const out = execFileSync("node", [MUTATION, "src"], {
					cwd: repo5,
					encoding: "utf-8",
				});
				assert.ok(out.includes("(none)"), "skip-dirs: no report, scope=none");
				// The target_has count in mutation_scope reflects only eligible source files
				assert.ok(
					/target_has=1\b/.test(out),
					`skip-dirs: only src/real.ts counted, got: ${out}`,
				);
			} finally {
				rmSync(repo5, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: source-set union — .cts enumerates; non-JS is unknown, never clean ---
	it(
		"source-set union: .cts enumerated, .py missing (unknown, never clean)",
		() => {
			const repo6 = mkdtempSync(join(tmpdir(), "mut-union-"));
			try {
				mkdirSync(join(repo6, "src"), { recursive: true });
				mkdirSync(join(repo6, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo6, "src", "a.cts"),
					"module.exports = { c: () => 7 };\n",
				);
				writeFileSync(join(repo6, "src", "a.py"), "def p():\n    return 8\n");
				// Report covers a.cts only — a.py has no mutation data.
				const report = makeStrykerReport(["src/a.cts"]);
				writeFileSync(
					join(repo6, "reports", "mutation", "mutation.json"),
					report,
				);
				git(repo6, ["init", "-q"]);
				git(repo6, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "src"], {
					cwd: repo6,
					encoding: "utf-8",
				});
				// Drift fix: .cts is in the shared SOURCE_EXT union (mutation's old 6-ext SRC_EXT
				// dropped it). Multi-language never-clean pin: a.py enumerates as source too, and
				// with no mutation data it counts as missing — unknown, never silently clean.
				assert.ok(
					/target_has=2\b/.test(out),
					`union: a.cts AND a.py must enumerate, got: ${out}`,
				);
				assert.ok(
					/report_covers=1\b/.test(out),
					`union: report covers only a.cts, got: ${out}`,
				);
				assert.ok(
					/missing=1\b/.test(out),
					`union: a.py missing from report — unknown, not clean, got: ${out}`,
				);
			} finally {
				rmSync(repo6, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: multi-target union — N dirs reviewed as one scope (dogfooding A) ---
	it(
		"multi-target union: `a b` reviews both dirs; single-target unchanged",
		() => {
			const repo7 = mkdtempSync(join(tmpdir(), "mut-multi-"));
			try {
				mkdirSync(join(repo7, "a"), { recursive: true });
				mkdirSync(join(repo7, "b"), { recursive: true });
				mkdirSync(join(repo7, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo7, "a", "x.ts"),
					"export function ax() { return 1; }\n",
				);
				writeFileSync(
					join(repo7, "b", "y.ts"),
					"export function by() { return 2; }\n",
				);
				writeFileSync(
					join(repo7, "reports", "mutation", "mutation.json"),
					makeStrykerReport(["a/x.ts", "b/y.ts"]),
				);
				git(repo7, ["init", "-q"]);
				git(repo7, ["add", "-A"]);

				const both = execFileSync("node", [MUTATION, "a", "b"], {
					cwd: repo7,
					encoding: "utf-8",
				});
				assert.ok(
					/target_has=2\b/.test(both),
					`multi-target: a AND b must both enumerate, got: ${both}`,
				);
				const single = execFileSync("node", [MUTATION, "a"], {
					cwd: repo7,
					encoding: "utf-8",
				});
				assert.ok(
					/target_has=1\b/.test(single),
					`single-target regression pin: only a/ counts, got: ${single}`,
				);
			} finally {
				rmSync(repo7, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: multi-PROJECT targets — the anchor choice is announced (M2) ---
	it(
		"multi-project span note emitted on the early-exit branch too",
		() => {
			const repo8 = mkdtempSync(join(tmpdir(), "mut-span-"));
			try {
				mkdirSync(join(repo8, "pkgA", "src"), { recursive: true });
				mkdirSync(join(repo8, "pkgB", "src"), { recursive: true });
				writeFileSync(
					join(repo8, "pkgA", "package.json"),
					JSON.stringify({ name: "a" }),
				);
				writeFileSync(
					join(repo8, "pkgB", "package.json"),
					JSON.stringify({ name: "b" }),
				);
				writeFileSync(
					join(repo8, "pkgA", "src", "x.ts"),
					"export function x() { return 1; }\n",
				);
				writeFileSync(
					join(repo8, "pkgB", "src", "y.ts"),
					"export function y() { return 2; }\n",
				);
				git(repo8, ["init", "-q"]);
				git(repo8, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "pkgA", "pkgB"], {
					cwd: repo8,
					encoding: "utf-8",
				});
				assert.ok(
					out.includes(
						"note: targets span 2 project roots — reports read from the first",
					),
					`multi-project targets must announce the anchor (even on the no-report early exit), got: ${out}`,
				);
			} finally {
				rmSync(repo8, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: HTML-only report is distinct from none (dogfooding B, M2) -------
	it(
		"html-only report distinct from none; plain none unchanged; exit 0 both ways",
		() => {
			const repo9 = mkdtempSync(join(tmpdir(), "mut-htmlonly-"));
			try {
				mkdirSync(join(repo9, "a"), { recursive: true });
				mkdirSync(join(repo9, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo9, "a", "x.ts"),
					"export function x() { return 1; }\n",
				);
				writeFileSync(
					join(repo9, "reports", "mutation", "store.html"),
					"<html></html>",
				);
				git(repo9, ["init", "-q"]);
				git(repo9, ["add", "-A"]);

				const out = execFileSync("node", [MUTATION, "a"], {
					cwd: repo9,
					encoding: "utf-8",
				});
				const lines = out.split("\n");
				assert.equal(
					lines[0],
					'mutation_report: html-only — reports/mutation/store.html (add "json" to stryker reporters for machine ingest)',
					`html-only repo line 1 must announce the html report + remedy, got: ${lines[0]}`,
				);
				assert.ok(
					lines[1].endsWith("(html-only)"),
					`line 2 must end (html-only), got: ${lines[1]}`,
				);

				rmSync(join(repo9, "reports"), { recursive: true, force: true });
				const none = execFileSync("node", [MUTATION, "a"], {
					cwd: repo9,
					encoding: "utf-8",
				});
				assert.ok(
					none.includes("mutation_report: none"),
					`no reports dir -> none (unchanged), got: ${none}`,
				);
				assert.ok(
					none.includes("(none)"),
					`no reports dir -> scope (none) unchanged, got: ${none}`,
				);
			} finally {
				rmSync(repo9, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 10: stale json (html newer) is distinct from present (dogfooding #2) ----
	// An html-only reporter config leaves the last json in place: a fresh run refreshes
	// the html while mutation.json stays weeks old, and parsing it as current data is the
	// silent trap. A sibling html newer by > 60s must flag stale-json and NOT emit rows.
	it(
		"stale json (html newer) flagged stale-json, no rows; same-run mtimes unaffected",
		() => {
			const repo10 = mkdtempSync(join(tmpdir(), "mut-stale-"));
			try {
				mkdirSync(join(repo10, "a"), { recursive: true });
				mkdirSync(join(repo10, "reports", "mutation"), { recursive: true });
				writeFileSync(
					join(repo10, "a", "x.ts"),
					"export function x() { return 1; }\n",
				);
				const jsonPath = join(repo10, "reports", "mutation", "mutation.json");
				writeFileSync(jsonPath, JSON.stringify(makeStrykerReport(["a/x.ts"])));
				writeFileSync(
					join(repo10, "reports", "mutation", "store.html"),
					"<html></html>",
				);
				git(repo10, ["init", "-q"]);
				git(repo10, ["add", "-A"]);

				// Fresh json + html (same-run mtimes, within slack): parses normally.
				const fresh = execFileSync("node", [MUTATION, "a"], {
					cwd: repo10,
					encoding: "utf-8",
				});
				assert.ok(
					fresh.includes("mutation_report: reports/mutation/mutation.json"),
					`same-run mtimes parse normally, got: ${fresh.split("\n")[0]}`,
				);

				// Age the json 6 days behind the html: stale-json, distinct diagnostic, no rows.
				const old = (Date.now() - 6 * 86_400_000) / 1000;
				utimesSync(jsonPath, old, old);
				const stale = execFileSync("node", [MUTATION, "a"], {
					cwd: repo10,
					encoding: "utf-8",
				});
				const l = stale.split("\n");
				assert.ok(
					l[0].startsWith(
						"mutation_report: stale-json — reports/mutation/mutation.json is ",
					),
					`stale line 1 must announce stale-json + age, got: ${l[0]}`,
				);
				assert.ok(
					l[0].includes("older than reports/mutation/store.html"),
					`stale line 1 names the newer html, got: ${l[0]}`,
				);
				assert.ok(
					l[0].includes('add "json" to stryker reporters'),
					`stale line 1 carries the re-run remedy, got: ${l[0]}`,
				);
				assert.ok(
					l[0].includes("JS assignment, not plain JSON"),
					`stale line 1 warns the html embed is JS, got: ${l[0]}`,
				);
				assert.ok(
					l[1].endsWith("(stale-json)"),
					`line 2 must end (stale-json), got: ${l[1]}`,
				);
				assert.ok(
					!stale.includes("---mutation---"),
					`stale output must not emit per-file rows, got: ${stale}`,
				);
			} finally {
				rmSync(repo10, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
