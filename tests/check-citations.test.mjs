// check-citations.test.mjs — golden test for the ambiguous-citation gate.
//
//   npx vitest run tests/check-citations.test.mjs
//
// Builds a throwaway repo with TWO files named service.ts (ambiguous) and one uniquely
// named file, then runs the gate over artifacts that mix good and bad cites.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const SCRIPT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"skills",
	"_shared",
	"check-citations.mjs",
);
const tmp = mkdtempSync(join(tmpdir(), "check-cites-"));
const root = join(tmp, "repo");

describe("check-citations", () => {
	// two service.ts (ambiguous), one unique file
	it(
		"two service.ts (ambiguous), one unique file",
		() => {
			mkdirSync(join(root, "a"), { recursive: true });
			mkdirSync(join(root, "b"), { recursive: true });
			writeFileSync(
				join(root, "a", "service.ts"),
				"export const a = 1;\n".repeat(400),
			);
			writeFileSync(
				join(root, "b", "service.ts"),
				"export const b = 1;\n".repeat(400),
			);
			writeFileSync(
				join(root, "a", "loadcap.ts"),
				"export const cap = 1;\n".repeat(50),
			);

			const run = (artifact) =>
				spawnSync("node", [SCRIPT, artifact, "--root", root], {
					encoding: "utf-8",
				});

			// 1. artifact with an ambiguous bare basename -> FAIL (exit 1)
			const bad = join(tmp, "bad.md");
			writeFileSync(
				bad,
				"## Findings\n- OUTPUT `service.ts:329` into aggregate\n- owner `a/loadcap.ts:12`\n",
			);
			const r1 = run(bad);
			assert.equal(r1.status, 1, "ambiguous `service.ts:329` must fail");
			assert.match(r1.stderr, /service\.ts:329/, "names the offending cite");
			assert.match(
				r1.stderr,
				/2 files named service\.ts/,
				"reports the ambiguity count",
			);

			// 2. clean artifact: repo-relative service.ts + unique bare basename + new file -> OK
			const good = join(tmp, "good.md");
			writeFileSync(
				good,
				"## Findings\n- OUTPUT `a/service.ts:329` (path-qualified)\n- owner `loadcap.ts:12` (unique basename, greppable)\n- NEW `a/brand-new.ts:5` (0 matches, out of scope)\n",
			);
			const r2 = run(good);
			assert.equal(
				r2.status,
				0,
				"qualified + unique + new-file cites must pass",
			);
			assert.match(r2.stderr, /OK/, "prints OK on a clean artifact");

			// 3. self-paths and template tokens are exempt
			const exempt = join(tmp, "exempt.md");
			writeFileSync(
				exempt,
				"## Findings\n- see `.odin/artifacts/foo.md:3`\n- template `{file}.ts:5`\n- url https://x.io/service.ts:1\n",
			);
			const r3 = run(exempt);
			assert.equal(
				r3.status,
				0,
				".odin/ self-paths, template tokens, and URLs are exempt",
			);

			// 4. line-less ambiguous MENTION -> FAIL (the grader's CITE_RE counts mentions without
			// :line, so the gate must too — the AR-1 88%-resolvable class)
			const badMention = join(tmp, "bad-mention.md");
			writeFileSync(
				badMention,
				"## System Model\n- ripple-group g1 (`service.ts`, `loadcap.ts`)\n",
			);
			const r4 = run(badMention);
			assert.equal(
				r4.status,
				1,
				"ambiguous line-less `service.ts` mention must fail",
			);
			assert.match(
				r4.stderr,
				/2 files named service\.ts/,
				"reports the mention's ambiguity count",
			);

			// 5. line-less UNIQUE mention stays fine
			const okMention = join(tmp, "ok-mention.md");
			writeFileSync(
				okMention,
				"## Notes\n- the `loadcap.ts` helper owns the cap\n- qualified `a/service.ts` mention\n",
			);
			const r5 = run(okMention);
			assert.equal(
				r5.status,
				0,
				"unique / qualified line-less mentions must pass",
			);
		},
		TEST_TIMEOUT,
	);

	// A Windows checkout (core.autocrlf) gives the artifact CRLF lines: its frontmatter is
	// still frontmatter, never scanned as body.
	it(
		"skips CRLF frontmatter like LF frontmatter",
		() => {
			const repo = join(tmp, "crlf-repo");
			for (const dir of ["a", "b"]) {
				mkdirSync(join(repo, dir), { recursive: true });
				writeFileSync(join(repo, dir, "service.ts"), "export {};\n");
			}
			const artifact = (eol) =>
				[
					"---",
					"source: `service.ts:3`",
					"---",
					"## Findings",
					"- none",
					"",
				].join(eol);
			for (const [name, eol] of [
				["lf.md", "\n"],
				["crlf.md", "\r\n"],
			]) {
				const path = join(tmp, name);
				writeFileSync(path, artifact(eol));
				const r = spawnSync("node", [SCRIPT, path, "--root", repo], {
					encoding: "utf-8",
				});
				assert.equal(
					r.status,
					0,
					`${name}: frontmatter is not scanned (${r.stderr})`,
				);
			}
		},
		TEST_TIMEOUT,
	);

	// W3 F3b B5: the gate and the store share one rule (citation-grammar.mjs
	// isAmbiguous), so they never drift: a bare name of a file at the repository root
	// (README.md:101) is repo-relative already and accepted in both; a bare name of
	// two nested files (evidence.ts:10) is refused in both.
	it(
		"B5: a root-level README.md:101 passes and evidence.ts:10 fails, exactly as the store's isAmbiguous says",
		async () => {
			const { basenameCounts, isAmbiguous } = await import(
				"../skills/_shared/citation-grammar.mjs"
			);
			const repo = join(tmp, "root-file-repo");
			for (const dir of ["docs", "src", "tests/helpers"])
				mkdirSync(join(repo, dir), { recursive: true });
			writeFileSync(join(repo, "README.md"), "# app\n".repeat(200));
			writeFileSync(join(repo, "docs", "README.md"), "# docs\n");
			writeFileSync(join(repo, "src", "evidence.ts"), "export {};\n");
			writeFileSync(
				join(repo, "tests", "helpers", "evidence.ts"),
				"export {};\n",
			);
			const counts = basenameCounts(repo);
			const gate = (cite) => {
				const path = join(tmp, "b5.md");
				writeFileSync(path, `## Findings\n- see \`${cite}\`\n`);
				return spawnSync("node", [SCRIPT, path, "--root", repo], {
					encoding: "utf-8",
				});
			};
			for (const [cite, tok] of [
				["README.md:101", "README.md"],
				["evidence.ts:10", "evidence.ts"],
			]) {
				const r = gate(cite);
				assert.equal(
					r.status === 1,
					isAmbiguous(tok, counts),
					`${cite}: gate and store agree (${r.stderr})`,
				);
			}
			assert.equal(gate("README.md:101").status, 0);
			assert.equal(gate("evidence.ts:10").status, 1);
		},
		TEST_TIMEOUT,
	);

	afterAll(() => {
		rmSync(tmp, { recursive: true, force: true });
	});
});
