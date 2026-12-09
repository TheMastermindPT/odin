// citation-grammar.test.mjs — unit tests for the single-sourced citation grammar
// shared by check-citations.mjs, grade-artifact.mjs, and store.mjs.
//
//   npx vitest run tests/citation-grammar.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";
import {
	basenameCounts,
	CITE_RE,
	citesIn,
	EXEMPT_RE,
	fileIndex,
	isAmbiguous,
} from "../skills/_shared/citation-grammar.mjs";

describe("citation-grammar", () => {
	// 1. CITE_RE captures the range end; citesIn surfaces line-only, line-range, and
	//    no-line cites distinctly.
	it("CITE_RE captures range end; line-only/line-range/no-line surfaced distinctly", () => {
		const out = citesIn(
			"see lib/api/service.ts:10-20 and lib/api/util.ts:7 and docs/x.md",
		);
		assert.deepEqual(out, [
			{
				raw: "lib/api/service.ts:10-20",
				tok: "lib/api/service.ts",
				line: 10,
				end: 20,
			},
			{ raw: "lib/api/util.ts:7", tok: "lib/api/util.ts", line: 7, end: null },
			{ raw: "docs/x.md", tok: "docs/x.md", line: null, end: null },
		]);
	});

	// 2. EXEMPT_RE is the reconciled union — provenance mentions of the plugin's own
	//    helpers (including the two this feature introduces) and artifact self-paths
	//    are never citations.
	it("EXEMPT_RE union: helper-provenance + self-paths exempt; a real .mjs cite still surfaces", () => {
		assert.deepEqual(
			citesIn(
				"via check-citations.mjs:12 + store.mjs + citation-grammar.mjs + .odin/artifacts/plans/x.md",
			),
			[],
		);
		assert.deepEqual(citesIn("service.mjs:4"), [
			{ raw: "service.mjs:4", tok: "service.mjs", line: 4, end: null },
		]);
	});

	// 3. basenameCounts + isAmbiguous implement the gate's exact ambiguity rule,
	//    including the skip-dir and .github edges.
	it("basenameCounts + isAmbiguous: skip-dirs, .github edge, path-qualified + zero-match exclusions", () => {
		const tmp = mkdtempSync(join(tmpdir(), "cite-grammar-"));
		try {
			mkdirSync(join(tmp, "a"), { recursive: true });
			mkdirSync(join(tmp, "b"), { recursive: true });
			mkdirSync(join(tmp, "x"), { recursive: true });
			mkdirSync(join(tmp, "node_modules"), { recursive: true });
			mkdirSync(join(tmp, ".github"), { recursive: true });
			writeFileSync(join(tmp, "a", "service.ts"), "export const a = 1;\n");
			writeFileSync(join(tmp, "b", "service.ts"), "export const b = 1;\n");
			writeFileSync(join(tmp, "only.ts"), "export const c = 1;\n");
			writeFileSync(
				join(tmp, "node_modules", "dup.ts"),
				"export const d = 1;\n",
			);
			writeFileSync(join(tmp, "x", "dup.ts"), "export const e = 1;\n");
			writeFileSync(join(tmp, ".github", "ci.yml"), "name: ci\n");

			const counts = basenameCounts(tmp);
			assert.equal(
				counts.get("service.ts"),
				2,
				"two service.ts across a/ and b/",
			);
			assert.equal(
				counts.get("dup.ts"),
				1,
				"node_modules/dup.ts skipped — only x/dup.ts counts",
			);
			assert.equal(
				counts.get("ci.yml"),
				1,
				".github is walked (CI workflows are cited)",
			);

			assert.equal(
				isAmbiguous("service.ts", counts),
				true,
				"bare basename resolving to 2 files is ambiguous",
			);
			assert.equal(
				isAmbiguous("only.ts", counts),
				false,
				"unique bare basename is greppable",
			);
			assert.equal(
				isAmbiguous("a/service.ts", counts),
				false,
				"forward-slash path is already disambiguated",
			);
			assert.equal(
				isAmbiguous("a\\service.ts", counts),
				false,
				"backslash path is already disambiguated",
			);
			assert.equal(
				isAmbiguous("ghost.ts", counts),
				false,
				"0 matches is out of scope (hallucination check elsewhere)",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// 4. Golden characterization of the walk semantics shared by basenameCounts and
	//    fileIndex (L0-03 dedup) — these cases pass BEFORE and AFTER the walkTree
	//    extraction, proving the refactor behaviour-preserving: SKIP dirs and dot-dirs
	//    excluded, .github kept, relative POSIX paths, ambiguity unchanged.
	it("golden walk semantics: fileIndex + basenameCounts agree on skip/keep rules; dot-files indexed", () => {
		const tmp = mkdtempSync(join(tmpdir(), "cite-walk-"));
		try {
			mkdirSync(join(tmp, "sub"), { recursive: true });
			mkdirSync(join(tmp, "node_modules"), { recursive: true });
			mkdirSync(join(tmp, ".hidden"), { recursive: true });
			mkdirSync(join(tmp, ".github"), { recursive: true });
			writeFileSync(join(tmp, "a.mjs"), "export const a = 1;\n");
			writeFileSync(join(tmp, "sub", "a.mjs"), "export const a2 = 1;\n");
			writeFileSync(join(tmp, "sub", "b.txt"), "text\n");
			writeFileSync(
				join(tmp, "node_modules", "x.mjs"),
				"export const x = 1;\n",
			);
			writeFileSync(join(tmp, ".hidden", "y.mjs"), "export const y = 1;\n");
			writeFileSync(join(tmp, ".github", "wf.yml"), "name: wf\n");
			writeFileSync(join(tmp, ".env.example"), "API_KEY=\n");
			writeFileSync(join(tmp, "sub", ".gitignore"), "dist\n");

			assert.deepEqual(
				fileIndex(tmp).sort(),
				[
					".env.example",
					".github/wf.yml",
					"a.mjs",
					"sub/.gitignore",
					"sub/a.mjs",
					"sub/b.txt",
				],
				"fileIndex: SKIP + dot-DIRS excluded, .github kept, dot-FILES indexed, relative POSIX paths",
			);
			const counts = basenameCounts(tmp);
			assert.equal(counts.get("a.mjs"), 2, "a.mjs counted at root and sub/");
			assert.equal(counts.get("b.txt"), 1, "b.txt counted once");
			assert.equal(counts.get("wf.yml"), 1, ".github walked");
			assert.equal(counts.get("x.mjs"), undefined, "node_modules skipped");
			assert.equal(counts.get("y.mjs"), undefined, "dot-dir skipped");
			// Dot-FILES are tracked, citable evidence targets — a dot-blind walk made
			// `store add` reject `.env.example` as "not a repo file" (dogfooding #3).
			assert.equal(counts.get(".env.example"), 1, "root dot-file indexed");
			assert.equal(counts.get(".gitignore"), 1, "nested dot-file indexed");
			assert.equal(
				isAmbiguous("a.mjs", counts),
				false,
				"a root file's bare name is its repo-relative path (P9)",
			);
			assert.equal(
				isAmbiguous("a.mjs", new Map([["a.mjs", 2]])),
				true,
				"duplicated basename with no root file known stays ambiguous",
			);
			assert.equal(
				isAmbiguous("sub/a.mjs", counts),
				false,
				"path-qualified never ambiguous",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	// 5. Unmatched leading parentheses from prose-parenthesized citations are
	//    stripped while balanced route-group segments stay intact, and exempt
	//    tokens inside parentheses stay exempt.
	it("strips unmatched leading parens in citesIn without breaking route groups or exemptions", () => {
		assert.deepEqual(citesIn("see (lib/generation/foo.ts:21) for details"), [
			{
				raw: "lib/generation/foo.ts:21",
				tok: "lib/generation/foo.ts",
				line: 21,
				end: null,
			},
		]);
		assert.deepEqual(citesIn("see (app/(auth)/login.ts:10)"), [
			{
				raw: "app/(auth)/login.ts:10",
				tok: "app/(auth)/login.ts",
				line: 10,
				end: null,
			},
		]);
		assert.deepEqual(citesIn("nested ((lib/foo.ts:5-9)) cite"), [
			{
				raw: "lib/foo.ts:5-9",
				tok: "lib/foo.ts",
				line: 5,
				end: 9,
			},
		]);
		assert.deepEqual(citesIn("root route group (auth)/login.ts:10"), [
			{
				raw: "(auth)/login.ts:10",
				tok: "(auth)/login.ts",
				line: 10,
				end: null,
			},
		]);
		assert.deepEqual(citesIn("nested route group app/(auth)/login.ts:10"), [
			{
				raw: "app/(auth)/login.ts:10",
				tok: "app/(auth)/login.ts",
				line: 10,
				end: null,
			},
		]);
		assert.deepEqual(
			citesIn("exempt (.odin/artifacts/plans/x.md) and (store.mjs)"),
			[],
		);
		assert.deepEqual(citesIn("parenthesized root route ((auth)/login.ts:10)"), [
			{
				raw: "(auth)/login.ts:10",
				tok: "(auth)/login.ts",
				line: 10,
				end: null,
			},
		]);
		assert.deepEqual(citesIn("double balanced route ((auth))/login.ts:10"), [
			{
				raw: "((auth))/login.ts:10",
				tok: "((auth))/login.ts",
				line: 10,
				end: null,
			},
		]);
	});

	it("handles deeply nested leading parens in linear time", () => {
		const input = `${"(".repeat(20_000)}lib/foo.ts:1`;
		const start = performance.now();
		const out = citesIn(input);
		const elapsedMs = performance.now() - start;
		assert.deepEqual(out, [
			{
				raw: "lib/foo.ts:1",
				tok: "lib/foo.ts",
				line: 1,
				end: null,
			},
		]);
		assert.ok(
			elapsedMs < 200,
			`expected O(N) leading-paren trim under 200ms, got ${elapsedMs.toFixed(1)}ms`,
		);
	});

	// Sanity: the shared regexes are the exported objects the consumers import.
	it("Sanity: the shared regexes are the exported objects the consumers import", () => {
		assert.ok(
			CITE_RE instanceof RegExp && CITE_RE.flags.includes("g"),
			"CITE_RE is a global regex",
		);
		assert.ok(EXEMPT_RE instanceof RegExp, "EXEMPT_RE is a regex");
		void dirname;
	});
});
