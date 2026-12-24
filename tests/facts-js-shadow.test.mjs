// tests/facts-js-shadow.test.mjs: the text scanner in shadow beside the JS/TS facts of
// ast-grep, which decide (skills/_shared/facts/shadow.mjs, js-compare.mjs). With
// `facts.shadow` on, each JS/TS test the slice preflight located is placed by the scanner
// too, and every place the two do not agree is a line of
// `<git-common-dir>/odin/facts-shadow.jsonl`, then one summary. The facts are the run's
// own: ast-grep is not started again. The preflight's output never changes with it. Off,
// nothing is written.

import { execFileSync, spawnSync } from "node:child_process";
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsEngine } from "../skills/_shared/facts/js-session.mjs";
import { pythonEngine } from "../skills/_shared/facts/python-session.mjs";
import { factsSession } from "../skills/_shared/facts/session.mjs";
import { runFactsShadow } from "../skills/_shared/facts/shadow.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFLIGHT = join(ROOT, "skills/_shared/slice-preflight.mjs");
const TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-js-shadow-")));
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
const repo = () => {
	const dir = tempDir();
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	git(dir, "config", "core.autocrlf", "false");
	return dir;
};

const LOG = (dir) => join(dir, ".git", "odin", "facts-shadow.jsonl");
const logOf = (dir) =>
	readFileSync(LOG(dir), "utf-8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

/** A session over `dir`, as a run has one; `options` are its JS/TS engine's. */
const session = (dir, options = {}) =>
	factsSession([
		pythonEngine({ root: dir, env: { PATH: "" } }),
		jsEngine({ root: dir, ...options }),
	]);

/** Hands the shadow the located tests `asks` (`[path, text, title]`). */
const shadowRun = (dir, asks, options) =>
	runFactsShadow(
		{ root: dir, facts: session(dir, options) },
		asks.map(([path, source, title]) => ({ path, source, title })),
	);

// The scanner reads no `test.skip(…)` call inside a test.
const ANNOTATED = [
	'test("B3: w", async ({ page }) => {',
	'  test.skip(isCI, "slow");',
	'  await page.goto("/");',
	"});",
	"",
].join("\n");

describe("the syntax tree beside the scanner (real ast-grep)", () => {
	itReal(
		"B10, B20: 40 files that agree, asked on both sides, are one call and only a summary",
		() => {
			const dir = repo();
			const asks = Array.from({ length: 40 }, (_, n) => [
				`src/a${n}.test.ts`,
				`it("B1: y${n}", () => {});\n`,
				`B1: y${n}`,
			]);
			shadowRun(dir, [...asks, ...asks]);
			const log = logOf(dir);
			expect(log).toHaveLength(1);
			expect(log[0]).toMatchObject({
				kind: "summary",
				lang: "js",
				verdict: "ast",
				zone: "test-range",
				status: "ok",
				tool: { bin: expect.any(String), how: "PATH" },
				calls: 1,
				sources: 40,
				compared: 40,
				agreed: 40,
				disagreed: 0,
			});
		},
		TIMEOUT,
	);

	itReal(
		"B11: a skip only the syntax tree reads is one disagreement line; the tree decides",
		() => {
			const dir = repo();
			shadowRun(dir, [["web/a.spec.ts", ANNOTATED, "B3: w"]]);
			const [line, summary] = logOf(dir);
			expect(line).toMatchObject({
				kind: "disagreement",
				lang: "js",
				verdict: "ast",
				zone: "test-range",
				path: "web/a.spec.ts",
				test: "B3: w",
				scanner: { found: true, lines: [1, 4], skipped: false },
				adapter: {
					status: "ok",
					value: { found: true, lines: [1, 4], skipped: "conditional" },
				},
			});
			expect(line.blob).toMatch(/^[0-9a-f]{40}$/);
			expect(summary).toMatchObject({ compared: 1, agreed: 0, disagreed: 1 });
		},
		TIMEOUT,
	);

	itReal(
		"the title a preflight cut at a nested template literal is logged, though neither reader finds it",
		() => {
			const dir = repo();
			// biome-ignore-start lint/suspicious/noTemplateCurlyInString: source text
			const title = "B1: a ${n > 1 ? `${n} big` : `one`} box";
			const cut = "B1: a ${n > 1 ? ";
			// biome-ignore-end lint/suspicious/noTemplateCurlyInString: source text
			shadowRun(dir, [["a.test.ts", `it(\`${title}\`, () => {});\n`, cut]]);
			const [line, summary] = logOf(dir);
			expect(line).toMatchObject({
				kind: "disagreement",
				zone: "title",
				differs: "title cut",
				test: title,
				scanner: cut,
			});
			expect(summary).toMatchObject({
				compared: 1,
				agreed: 1,
				titles_compared: 1,
				titles_disagreed: 1,
			});
		},
		TIMEOUT,
	);
});

describe("no answer is never agreement", () => {
	it("B18: no ast-grep is an unavailable summary; nothing is compared", () => {
		const dir = repo();
		shadowRun(dir, [["a.test.ts", ANNOTATED, "B3: w"]], {
			env: { PATH: "" },
			required: false,
		});
		expect(logOf(dir)).toEqual([
			expect.objectContaining({
				kind: "summary",
				lang: "js",
				status: "unavailable",
				why: "none is on PATH",
				tool: null,
				calls: 0,
				tests: 1,
				compared: 0,
				agreed: 0,
			}),
		]);
	});

	it("an ast-grep that crashes is a broken summary; nothing agrees", () => {
		const dir = repo();
		const spawn = (_bin, args) =>
			args[0] === "--version"
				? { status: 0, stdout: "ast-grep 0.44.0\n", stderr: "" }
				: { status: 101, stdout: "", stderr: "panicked\n" };
		shadowRun(dir, [["a.test.ts", ANNOTATED, "B3: w"]], {
			configured: process.execPath,
			spawn,
			required: false,
		});
		expect(logOf(dir).at(-1)).toMatchObject({
			status: "broken",
			why: "ast-grep exited 101: panicked",
			compared: 0,
			agreed: 0,
		});
	});

	it("a JS part that fails keeps the Python lines of the log, and says so on stderr", () => {
		const dir = repo();
		const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		shadowRun(
			dir,
			[
				["test_a.py", "def test_a():\n    pass\n", "test_a"],
				["a.test.ts", ANNOTATED, "B3: w"],
			],
			{
				configured: process.execPath,
				spawn: () => {
					throw new Error("no room left");
				},
			},
		);
		expect(said).toHaveBeenCalledWith("facts-shadow: broken: no room left\n");
		said.mockRestore();
		expect(logOf(dir)).toEqual([
			expect.objectContaining({ kind: "summary", verdict: "ast" }),
		]);
	});

	it("a test absent on one side adds nothing, and a run with no JS/TS or Python test writes nothing", () => {
		const dir = repo();
		shadowRun(dir, [
			["a.test.ts", "", "B1: a"],
			["a_test.rb", "it 'B1: a'", "B1: a"],
		]);
		expect(existsSync(LOG(dir))).toBe(false);
	});
});

// ---- the slice preflight, on and off ----

const BRIEF = [
	"## Next Slice",
	"",
	"### Test Contract: s1",
	"",
	"- **Behavior B3**: b does a thing.",
	"  - Test: `B3: w` in `web/a.test.ts`",
	"  - Expected red: none - refactor pin",
	"",
].join("\n");

/** A repository whose slice commit adds web/a.test.ts; `run(config)` runs the preflight
    on it with `config` as the untracked `.odin/config.json`. */
const preflightRepo = () => {
	const dir = repo();
	put(dir, ".gitignore", ".odin/\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	const base = git(dir, "rev-parse", "HEAD");
	put(dir, "web/a.test.ts", ANNOTATED);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "slice");
	const brief = join(tempDir(), "brief.md");
	writeFileSync(brief, BRIEF);
	const run = (facts) => {
		put(dir, ".odin/config.json", JSON.stringify({ version: 1, facts }));
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			[PREFLIGHT, "--artifact", brief, "--slice", "s1", "--base", base].concat([
				"--candidate",
				"HEAD",
			]),
			{ cwd: dir, encoding: "utf-8" },
		);
		return { status, stdout, stderr };
	};
	return { dir, run };
};

describe("B21: the preflight's output is the same, shadow on or off", () => {
	it(
		"with no usable ast-grep the run stops the same, and nothing is logged",
		() => {
			const { dir, run } = preflightRepo();
			const astGrep = "../no/such/tool";
			const off = run({ shadow: false, astGrep });
			expect(off).toMatchObject({ status: 2, stdout: "" });
			expect(off.stderr).toContain(`facts.astGrep ${astGrep} does not exist`);
			expect(run({ shadow: true, astGrep })).toEqual(off);
			expect(existsSync(LOG(dir))).toBe(false);
		},
		TIMEOUT,
	);

	itReal(
		"on: the same output, the disagreement logged",
		() => {
			const { dir, run } = preflightRepo();
			const off = run({ shadow: false });
			expect(off).toMatchObject({ status: 0, stderr: "" });
			expect(existsSync(LOG(dir))).toBe(false);
			expect(run({ shadow: true })).toEqual(off);
			expect(logOf(dir)[0]).toMatchObject({
				kind: "disagreement",
				path: "web/a.test.ts",
				adapter: { value: { skipped: "conditional" } },
			});
		},
		TIMEOUT,
	);
});
