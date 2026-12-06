// coverage.test.mjs — golden-fixture test for coverage.mjs (Istanbul summary parsing).
// Builds a throwaway repo with a crafted coverage-summary.json and asserts the per-file
// stmt/branch/fn signal the T lens consumes. No dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const COV = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"skills",
	"architectural-review",
	"_helpers",
	"coverage.mjs",
);
const git = (repo, args) =>
	execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });

describe("coverage", () => {
	it(
		"summary.json parsed: per-file stmt/branch/fn + overall",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "cov-"));
			try {
				mkdirSync(join(repo, "src"), { recursive: true });
				mkdirSync(join(repo, "coverage"), { recursive: true });
				git(repo, ["init", "-q"]);
				// Compute root exactly as coverage.mjs will, so the absolute keys relativize correctly.
				const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
					cwd: repo,
					encoding: "utf-8",
				}).trim();
				const cell = (pct) => ({
					statements: { pct },
					branches: { pct },
					functions: { pct },
					lines: { pct },
				});
				const summary = {
					total: cell(50),
					[`${root}/src/covered.ts`]: cell(100),
					[`${root}/src/uncovered.ts`]: cell(0),
				};
				writeFileSync(
					join(repo, "coverage/coverage-summary.json"),
					JSON.stringify(summary),
				);

				const out = execFileSync("node", [COV, "."], {
					cwd: repo,
					encoding: "utf-8",
				});
				const rowFor = (name) =>
					out.split("\n").find((l) => l.includes(`src/${name}`));
				assert.ok(
					out.includes("coverage_overall: stmt=50% branch=50% fn=50%"),
					`overall line missing\n${out}`,
				);
				assert.ok(
					/branch=100%/.test(rowFor("covered.ts")),
					`covered.ts must be branch=100%, got: ${rowFor("covered.ts")}\n${out}`,
				);
				assert.ok(
					/branch=0%/.test(rowFor("uncovered.ts")),
					`uncovered.ts must be branch=0%, got: ${rowFor("uncovered.ts")}\n${out}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Multi-target union (dogfooding A): rows for files under ANY target ------
	it(
		"union emits rows under ANY target; single-target unchanged",
		() => {
			const repo2 = mkdtempSync(join(tmpdir(), "cov-multi-"));
			try {
				mkdirSync(join(repo2, "a"), { recursive: true });
				mkdirSync(join(repo2, "b"), { recursive: true });
				mkdirSync(join(repo2, "coverage"), { recursive: true });
				git(repo2, ["init", "-q"]);
				const root2 = execFileSync("git", ["rev-parse", "--show-toplevel"], {
					cwd: repo2,
					encoding: "utf-8",
				}).trim();
				const cell2 = (pct) => ({
					statements: { pct },
					branches: { pct },
					functions: { pct },
					lines: { pct },
				});
				writeFileSync(
					join(repo2, "coverage/coverage-summary.json"),
					JSON.stringify({
						total: cell2(50),
						[`${root2}/a/x.ts`]: cell2(80),
						[`${root2}/b/y.ts`]: cell2(60),
					}),
				);

				const both = execFileSync("node", [COV, "a", "b"], {
					cwd: repo2,
					encoding: "utf-8",
				});
				assert.ok(
					both.includes("a/x.ts") && both.includes("b/y.ts"),
					`union run must emit rows for BOTH targets\n${both}`,
				);
				const single = execFileSync("node", [COV, "a"], {
					cwd: repo2,
					encoding: "utf-8",
				});
				assert.ok(
					single.includes("a/x.ts") && !single.includes("b/y.ts"),
					`single-target run must emit only a/x.ts\n${single}`,
				);
				assert.ok(
					!both.includes("note: targets span"),
					`same project root -> no span note\n${both}`,
				);
			} finally {
				rmSync(repo2, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Broken != absent: malformed report degrades with a parse-error note, exit 0 ---
	it(
		"parse failure degrades with a distinct diagnostic",
		() => {
			const repo4 = mkdtempSync(join(tmpdir(), "cov-broken-"));
			try {
				mkdirSync(join(repo4, "coverage"), { recursive: true });
				git(repo4, ["init", "-q"]);
				writeFileSync(
					join(repo4, "coverage/coverage-summary.json"),
					"{ truncated",
				);
				const r = spawnSync("node", [COV, "."], {
					cwd: repo4,
					encoding: "utf-8",
				});
				assert.equal(
					r.status,
					0,
					`malformed report must not crash the helper (stderr: ${r.stderr})`,
				);
				assert.match(
					r.stdout,
					/coverage_report: {2}coverage-summary\.json \(parse-error: /,
					`parse failure must be a DISTINCT diagnostic, never "none"/clean:\n${r.stdout}`,
				);
			} finally {
				rmSync(repo4, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Multi-PROJECT targets: the report anchor is announced (M2) --------------
	it(
		"every project root's report named, never silent",
		() => {
			const repo3 = mkdtempSync(join(tmpdir(), "cov-span-"));
			try {
				mkdirSync(join(repo3, "pkgA"), { recursive: true });
				mkdirSync(join(repo3, "pkgB"), { recursive: true });
				writeFileSync(
					join(repo3, "pkgA", "package.json"),
					JSON.stringify({ name: "a" }),
				);
				writeFileSync(
					join(repo3, "pkgB", "package.json"),
					JSON.stringify({ name: "b" }),
				);
				git(repo3, ["init", "-q"]);
				const out3 = execFileSync("node", [COV, "pkgA", "pkgB"], {
					cwd: repo3,
					encoding: "utf-8",
				});
				// S5-coverage (D39): every project root's report is read; a further root gets an
				// also_coverage_report: line, so it is never silently dropped.
				assert.ok(
					/^also_coverage_report: \S*\/pkgB\tnone$/m.test(out3),
					`multi-project targets must name every root's report, got:\n${out3}`,
				);
				assert.ok(
					!out3.includes("note:"),
					`no first-root note any more, got:\n${out3}`,
				);
			} finally {
				rmSync(repo3, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
