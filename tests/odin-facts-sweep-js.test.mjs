// tests/odin-facts-sweep-js.test.mjs: `odin facts-sweep --lang js`, the one-shot
// comparison of the text scanner (test-ranges.mjs) and the syntax tree ast-grep reads
// (skills/_shared/facts/js.mjs) over every git-tracked `*.test.*` and `*.spec.*` JS/TS
// file under the root. It compares where each test is and how it is skipped, and how the
// `${…}` parts of a template title are read. Read-only, as the Python sweep, whose output
// does not change (tests/odin-facts-sweep.test.mjs). What one reader cannot read is never
// agreement.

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
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-js-sweep-")));
	dirs.push(dir);
	return dir;
};
const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
const put = (dir, path, text) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), text);
};
/** A git repository holding `files` (path -> text), all added to the index. */
const repo = (files) => {
	const dir = tempDir();
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "core.autocrlf", "false");
	for (const [path, text] of Object.entries(files)) put(dir, path, text);
	git(dir, "add", "-A");
	return dir;
};
const sweep = (dir, ...args) =>
	runOdin(["facts-sweep", "--lang", "js", ...args], dir);
const sweepJson = (dir, ...args) => {
	const run = sweep(dir, "--json", ...args);
	return { status: run.status, env: run.json() };
};

const AGREES = 'it("a", () => {});\n';
const ANNOTATED = 'test("w", () => {\n  test.skip();\n});\n';
// biome-ignore-start lint/suspicious/noTemplateCurlyInString: source text
const NESTED = "B1: a ${n > 1 ? `${n} big` : `one`} box";
const BRACE = 'B2: a ${open ? "{" : "}}"} brace';
const PLAIN = "B3: a ${kind} box";
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: source text

describe("the comparison (real ast-grep)", () => {
	itReal(
		"tests both readers place alike are agreement: exit 0, a summary naming the tool",
		() => {
			const dir = repo({ "a.test.ts": AGREES, "b.spec.jsx": AGREES });
			const run = sweep(dir);
			expect(run.status).toBe(0);
			expect(run.stdout).toMatch(/^facts-sweep \(js\): acceptable/);
			expect(run.stdout).toContain(
				"2 files, 2 tests: 2 compared, 2 agreed, 0 disagreed, 0 unsure in 0 files, 0 the scanner cannot read in 0 files, 0 broken tests in 0 files, 0 unavailable tests in 0 files; 0 of 0 titles with ${} parts read differently",
			);
			expect(run.stdout).toMatch(/ast-grep \d\S* \(PATH\): ok, 1 call, \d+ ms/);
			expect(run.stdout).toContain("no disagreements");
		},
		TIMEOUT,
	);

	itReal(
		"a disagreement is listed with what each reader said; --json fits the schema",
		() => {
			const dir = repo({ "a.spec.ts": ANNOTATED });
			const text = sweep(dir);
			expect(text.status).toBe(1);
			expect(text.stdout).toContain(
				"a.spec.ts::w  skip state  scanner: lines 1-3, not skipped  ast: lines 1-3, skipped (unconditional)",
			);
			const { status, env } = sweepJson(dir);
			expect(status).toBe(1);
			const schema = runOdin(["facts-sweep", "--schema"], dir).json();
			expect(validate(env, schema)).toEqual([]);
			expect(env).toMatchObject({
				verdict: "changes-required",
				data: {
					lang: "js",
					summary: { files: 1, tests: 1, compared: 1, agreed: 0, disagreed: 1 },
					disagreements: [
						{
							path: "a.spec.ts",
							test: "w",
							differs: "skip state",
							scanner: { found: true, lines: [1, 3], skipped: false },
							ast: { found: true, lines: [1, 3], skipped: "unconditional" },
						},
					],
				},
			});
		},
		TIMEOUT,
	);

	itReal(
		"a title cut at a nested template literal and one whose ${} ends at a } in a string are title disagreements",
		() => {
			const it_ = (title) => `it(\`${title}\`, () => {});\n`;
			const dir = repo({
				"a.test.ts": [NESTED, BRACE, PLAIN].map(it_).join(""),
			});
			const { status, env } = sweepJson(dir);
			expect(status).toBe(1);
			expect(
				env.data.title_disagreements.map((d) => [d.test, d.differs]),
			).toEqual([
				[NESTED, "title cut"],
				[BRACE, "title pattern"],
			]);
			expect(env.data.summary).toMatchObject({
				titles_compared: 3,
				titles_disagreed: 2,
			});
			// The scanner places no title with a ${} part.
			expect(env.data.disagreements.map((d) => d.differs)).toEqual([
				"missing in scanner",
				"missing in scanner",
				"missing in scanner",
			]);
		},
		TIMEOUT,
	);

	itReal(
		"text joined to a title is a test only the scanner names, never hidden as unsure",
		() => {
			const dir = repo({ "a.test.ts": 'it("B1: " + kind, () => {});\n' });
			const { env } = sweepJson(dir);
			expect(env.data.disagreements).toEqual([
				expect.objectContaining({ test: "B1: ", differs: "missing in ast" }),
			]);
		},
		TIMEOUT,
	);

	itReal(
		"comments around a test's name, and a method named like a test, are read alike",
		() => {
			const dir = repo({
				"a.test.ts": [
					'// Read before it.\nit("a", () => {});',
					'it.each([1]) // rows.\n("b", () => {});',
					'it(/* why. */ "c", () => {});',
					'/x/.test("d");',
				].join("\n"),
			});
			expect(sweepJson(dir).env).toMatchObject({
				verdict: "acceptable",
				data: { summary: { compared: 3, agreed: 3 } },
			});
		},
		TIMEOUT,
	);

	itReal(
		"what one reader cannot read is uncertain, listed, and never agreement",
		() => {
			const dir = repo({
				"unsure.test.tsx": 'it("a", () => {\n  render(<div>);\n});\n',
				"chain.test.ts": 'it.retry(3)("b", () => {});\n',
				"bare.test.ts": "const x = (;\n",
			});
			const { status, env } = sweepJson(dir);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			const { summary, unsure, scanner_unread } = env.data;
			expect(summary.agreed).toBe(0);
			expect(summary.unsure_files).toBe(3);
			expect(unsure.map((u) => u.path)).toEqual(
				expect.arrayContaining(["chain.test.ts", "bare.test.ts"]),
			);
			expect(
				summary.agreed +
					summary.disagreed +
					summary.unsure +
					summary.scanner_unread,
			).toBe(summary.compared);
			// The scanner stops at both syntax errors too: named, with no title to ask for.
			expect(scanner_unread.map((u) => [u.path, u.test])).toEqual([
				["bare.test.ts", null],
				["unsure.test.tsx", null],
			]);
		},
		TIMEOUT,
	);

	itReal(
		"a file only the scanner cannot read is counted apart, with its tests",
		() => {
			// In JavaScript a name with type-like arguments may be a compared value.
			const dir = repo({
				"a.test.mjs": 'const r = it < a > ("b", 1);\nit("c", () => {});\n',
			});
			const { env } = sweepJson(dir);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.scanner_unread.length).toBeGreaterThan(0);
			expect(env.data.summary.scanner_unread_files).toBe(1);
		},
		TIMEOUT,
	);

	itReal(
		"a file the scanner cannot read is named even when no title in it is written out, and such tests are counted",
		() => {
			const dir = repo({
				"a.test.mjs": "it(name, f);\nif (a) y\n++/[(]/.lastIndex;\n",
				"b.test.ts": "for (const t of all) it(t, () => {});\nit(name(), f);\n",
			});
			const only = sweepJson(dir).env;
			expect(only.verdict).toBe("uncertain");
			expect(only.data.scanner_unread).toEqual([
				{
					path: "a.test.mjs",
					test: null,
					why: "the scanner cannot read it to a balanced end",
				},
			]);
			expect(only.data.summary).toMatchObject({
				compared: 0,
				agreed: 0,
				scanner_unread: 0,
				scanner_unread_files: 1,
				computed_titles: 3,
			});
			expect(sweep(dir).stdout).toContain(
				"3 tests with a computed title, not compared",
			);
		},
		TIMEOUT,
	);

	itReal(
		"read-only: the repository and the shadow log are untouched; --out keeps the JSONL",
		() => {
			const dir = repo({ "a.spec.ts": ANNOTATED });
			const before = git(dir, "status", "--porcelain", "--ignored");
			const out = join(tempDir(), "sweep.jsonl");
			expect(sweep(dir, "--out", out).status).toBe(1);
			expect(git(dir, "status", "--porcelain", "--ignored")).toBe(before);
			expect(existsSync(join(dir, ".git", "odin"))).toBe(false);
			const lines = readFileSync(out, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(lines[0]).toMatchObject({
				kind: "disagreement",
				lang: "js",
				differs: "skip state",
			});
			expect(lines.at(-1)).toMatchObject({ kind: "summary", disagreed: 1 });
		},
		TIMEOUT,
	);
});

describe("without ast-grep, and which files are swept", () => {
	const noTool = JSON.stringify({
		version: 1,
		facts: { astGrep: "../no/such/tool" },
	});

	it(
		"no ast-grep is uncertain, every test unavailable and none agreed",
		() => {
			const dir = repo({ "a.test.ts": AGREES, "empty.test.ts": "" });
			put(dir, ".odin/config.json", noTool);
			const text = sweep(dir);
			expect(text.status).toBe(0);
			expect(text.stdout).toMatch(/^facts-sweep \(js\): uncertain/);
			expect(text.stdout).toContain(
				"ast-grep: unavailable: facts.astGrep ../no/such/tool does not exist",
			);
			expect(sweepJson(dir).env.data.summary).toMatchObject({
				files: 2,
				tests: 1,
				compared: 0,
				agreed: 0,
				unavailable_files: 2,
				unavailable_tests: 1,
			});
		},
		TIMEOUT,
	);

	it(
		"only tracked *.test.* and *.spec.* JS/TS files under --root count; a runner setting is named",
		() => {
			const dir = repo({
				"web/src/a.test.ts": AGREES,
				"web/src/b.spec.mjs": AGREES,
				"web/src/helper.ts": AGREES,
				"web/src/a.test.ts.snap": AGREES,
				"api/c.test.js": AGREES,
				"api/test_a.py": "def test_a():\n    pass\n",
				"web/vitest.config.ts":
					'export default { test: { include: ["checks/**"] } };\n',
				"web/playwright.config.ts":
					'// testMatch: "x"\nexport default { testDir: "e2e" };\n',
			});
			put(dir, ".odin/config.json", noTool);
			put(dir, "web/src/untracked.test.ts", AGREES);
			const all = sweepJson(dir).env;
			expect(all.data.summary.files).toBe(3);
			expect(all.diagnostics).toEqual([
				"web/vitest.config.ts sets include: not read; facts-sweep uses *.test.* and *.spec.* files",
			]);
			const web = sweepJson(dir, "--root", join(dir, "web")).env;
			expect(web.data.summary.files).toBe(2);
		},
		TIMEOUT,
	);

	it(
		"a sweep that compared nothing says so and is uncertain, in both languages",
		() => {
			const dir = repo({ "README.md": "x\n" });
			for (const lang of ["js", "python"]) {
				const run = runOdin(["facts-sweep", "--lang", lang], dir);
				expect(run.status, lang).toBe(0);
				expect(run.stdout, lang).toMatch(/^facts-sweep.*: uncertain\n/);
				expect(run.stdout, lang).toContain(
					"note: nothing was compared: no test file found",
				);
				const env = runOdin(
					["facts-sweep", "--json", "--lang", lang],
					dir,
				).json();
				expect(env.verdict, lang).toBe("uncertain");
				expect(env.diagnostics, lang).toEqual([
					"nothing was compared: no test file found",
				]);
			}
		},
		TIMEOUT,
	);

	itReal(
		"every extension the adapter reads is swept, in any case",
		() => {
			const names = [
				"UP.test.TS",
				"a.Spec.Tsx",
				"b.test.MJS",
				"c.test.cjs",
				"d.test.mts",
				"e.test.cts",
				"f.spec.jsx",
				"g.test.js",
			];
			const dir = repo({
				...Object.fromEntries(names.map((name) => [name, AGREES])),
				"h.test.json": "{}\n",
			});
			expect(sweepJson(dir).env).toMatchObject({
				verdict: "acceptable",
				data: { summary: { files: 8, compared: 8, agreed: 8 } },
			});
		},
		TIMEOUT,
	);

	it(
		"--lang takes python (the default) or js, and nothing else",
		() => {
			const dir = repo({ "README.md": "x\n" });
			const plain = runOdin(["facts-sweep", "--json"], dir).json();
			const python = runOdin(
				["facts-sweep", "--json", "--lang", "python"],
				dir,
			).json();
			expect(python).toEqual(plain);
			expect(plain.data).not.toHaveProperty("lang");
			const bad = runOdin(["facts-sweep", "--json", "--lang", "ruby"], dir);
			expect(bad.status).toBe(2);
			expect(bad.json().summary).toContain("--lang must be python or js");
		},
		TIMEOUT,
	);
});
