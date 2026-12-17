// tests/odin-facts-sweep.test.mjs: `odin facts-sweep [--root <dir>] [--json] [--out <file>]`,
// a one-shot comparison of the test scanner (test-ranges.mjs locateTest) and the Python
// facts adapter over every git-tracked pytest file (`test_*.py`, `*_test.py`) under the
// root. Each test the scanner finds, and each one only the adapter finds, is compared
// the way the shadow compares (facts/shadow.mjs), one adapter call per `.venv`. The
// output is a readable summary and the list of disagreements (`--json`: the odin
// envelope); `--out` keeps the disagreement lines as JSONL. Nothing is written to the
// repository and the shadow log is never touched. No usable Python and a file Python
// cannot parse are never agreement. Cases that need a real Python skip, naming why,
// without one.

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { bareVenv, itPython, REAL_PYTHON } from "./helpers/real-python.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

let venv;
beforeAll(() => {
	if (REAL_PYTHON !== undefined) venv = bareVenv();
}, TIMEOUT);
afterAll(() => venv?.remove());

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
const tempDir = (prefix) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
};

/** A git repository holding `files` (path -> text), all added to the index; its
    `.venv` linked to the shared real one when `python`. */
const repo = (files, { python = false } = {}) => {
	const dir = tempDir("odin-facts-sweep-");
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "core.autocrlf", "false");
	put(dir, ".gitignore", ".venv\n");
	for (const [path, text] of Object.entries(files)) put(dir, path, text);
	git(dir, "add", "-A");
	if (python)
		symlinkSync(join(venv.dir, ".venv"), join(dir, ".venv"), "junction");
	return dir;
};

const sweep = (dir, ...args) => runOdin(["facts-sweep", ...args], dir);
const sweepJson = (dir, ...args) => {
	const run = sweep(dir, "--json", ...args);
	return { status: run.status, env: run.json() };
};

const AGREES = "def test_a():\n    assert 1\n";

// A line at column 0 inside a triple-quoted string ends the scanner's test early.
const COLUMN_ZERO = [
	"def test_b():",
	'    s = """',
	"x",
	'"""',
	"    assert s",
	"",
].join("\n");

// The same column-0 line inside a class: the scanner then reads the next method as a
// module-level function, which the adapter places in its class.
const LOST_CLASS = [
	"class TestA:",
	"    def test_one(self):",
	'        s = """',
	"x",
	'"""',
	"        assert s",
	"",
	"    def test_two(self):",
	"        pass",
	"",
].join("\n");

// `pytest` imported under another name: only the adapter reads the skip.
const ALIASED_IMPORT = [
	"import pytest as pt",
	"",
	"@pt.mark.skip",
	"def test_s():",
	"    pass",
	"",
].join("\n");

describe("the comparison (real Python)", () => {
	itPython(
		"a test both engines place alike is agreement: exit 0, a readable summary naming the venv",
		() => {
			const dir = repo({ "tests/test_a.py": AGREES }, { python: true });
			const run = sweep(dir);
			expect(run.status).toBe(0);
			expect(run.stdout).toMatch(/^facts-sweep: acceptable/);
			expect(run.stdout).toContain(
				"1 file, 1 test: 1 compared, 1 agreed, 0 disagreed, 0 unsure, 0 broken tests in 0 files, 0 unavailable tests in 0 files",
			);
			expect(run.stdout).toMatch(/venv \.venv: ok \(Python 3\.\d+/);
			expect(run.stdout).toContain("no disagreements");
		},
		TIMEOUT,
	);

	itPython(
		"a range disagreement is listed with what each engine said; --json fits the schema",
		() => {
			const dir = repo({ "tests/test_x.py": COLUMN_ZERO }, { python: true });
			const text = sweep(dir);
			expect(text.status).toBe(1);
			expect(text.stdout).toMatch(/^facts-sweep: changes-required/);
			expect(text.stdout).toContain(
				"tests/test_x.py::test_b  range  scanner: lines 1-2, not skipped  ast: lines 1-5, not skipped",
			);
			const { status, env } = sweepJson(dir);
			expect(status).toBe(1);
			const schema = sweep(dir, "--schema").json();
			expect(validate(env, schema)).toEqual([]);
			expect(env).toMatchObject({
				contract: 1,
				command: "facts-sweep",
				status: "ok",
				verdict: "changes-required",
				data: {
					summary: {
						files: 1,
						tests: 1,
						compared: 1,
						agreed: 0,
						disagreed: 1,
						unsure: 0,
						broken_files: 0,
						broken_tests: 0,
						unavailable_files: 0,
						unavailable_tests: 0,
						venvs: [expect.objectContaining({ venv: ".venv", status: "ok" })],
					},
					disagreements: [
						{
							path: "tests/test_x.py",
							test: "test_b",
							differs: "range",
							scanner: { found: true, lines: [1, 2], skipped: false },
							ast: { found: true, lines: [1, 5], skipped: false },
						},
					],
				},
			});
		},
		TIMEOUT,
	);

	itPython(
		"a test only the adapter finds is missing in the scanner; one only the scanner finds is missing in ast",
		() => {
			const dir = repo({ "tests/test_c.py": LOST_CLASS }, { python: true });
			const { env } = sweepJson(dir);
			const byTest = Object.fromEntries(
				env.data.disagreements.map((d) => [d.test, d.differs]),
			);
			expect(byTest).toEqual({
				"TestA::test_one": "range",
				test_two: "missing in ast",
				"TestA::test_two": "missing in scanner",
			});
			expect(env.data.summary).toMatchObject({ tests: 3, disagreed: 3 });
		},
		TIMEOUT,
	);

	itPython(
		"a skip only one engine reads is a skip-state disagreement",
		() => {
			const dir = repo({ "tests/test_s.py": ALIASED_IMPORT }, { python: true });
			const { env } = sweepJson(dir);
			expect(env.data.disagreements).toEqual([
				expect.objectContaining({
					test: "test_s",
					differs: "skip state",
					scanner: { found: true, lines: [3, 5], skipped: false },
					ast: { found: true, lines: [3, 5], skipped: "unconditional" },
				}),
			]);
		},
		TIMEOUT,
	);

	itPython(
		"a file Python cannot parse is broken, never agreement, even one the scanner finds no test in",
		() => {
			const dir = repo(
				{
					"tests/test_bad.py": "def test_ok():\n    pass\ndef test_bad(:\n",
					"tests/test_worse.py": "x = (\n",
				},
				{ python: true },
			);
			const { status, env } = sweepJson(dir);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.summary).toMatchObject({
				agreed: 0,
				broken_files: 2,
				broken_tests: 2,
			});
			expect(env.data.broken).toEqual([
				{
					path: "tests/test_bad.py",
					tests: 2,
					why: expect.stringMatching(/^SyntaxError line 3 \(Python 3/),
				},
				{
					path: "tests/test_worse.py",
					tests: 0,
					why: expect.stringMatching(/^SyntaxError line \d+ \(Python 3/),
				},
			]);
		},
		TIMEOUT,
	);

	itPython(
		"read-only: the repository and the shadow log are untouched; --out keeps the JSONL",
		() => {
			const dir = repo({ "tests/test_x.py": COLUMN_ZERO }, { python: true });
			const before = git(dir, "status", "--porcelain", "--ignored");
			const out = join(tempDir("odin-facts-sweep-out-"), "sweep.jsonl");
			const run = sweep(dir, "--out", out);
			expect(run.status).toBe(1);
			expect(git(dir, "status", "--porcelain", "--ignored")).toBe(before);
			expect(existsSync(join(dir, ".git", "odin"))).toBe(false);
			const lines = readFileSync(out, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(lines[0]).toMatchObject({
				kind: "disagreement",
				path: "tests/test_x.py",
				test: "test_b",
				differs: "range",
			});
			expect(lines.at(-1)).toMatchObject({ kind: "summary", disagreed: 1 });
		},
		TIMEOUT,
	);
});

describe("without Python, and which files are swept", () => {
	it(
		"no usable Python is uncertain, every test unavailable and none agreed",
		() => {
			const dir = repo({ "tests/test_a.py": AGREES });
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, facts: { python: "no/such/python" } }),
			);
			const text = sweep(dir);
			expect(text.status).toBe(0);
			expect(text.stdout).toMatch(/^facts-sweep: uncertain/);
			expect(text.stdout).toMatch(
				/venv \(none\): unavailable: facts\.python no\/such\/python not run/,
			);
			const { env } = sweepJson(dir);
			expect(env).toMatchObject({ status: "ok", verdict: "uncertain" });
			expect(env.data.summary).toMatchObject({
				tests: 1,
				compared: 0,
				agreed: 0,
				unavailable_files: 1,
				unavailable_tests: 1,
			});
		},
		TIMEOUT,
	);

	it(
		"no usable Python over a file the scanner finds no test in is still uncertain, never acceptable",
		() => {
			const dir = repo({
				"tests/test_gen.py": "def test_x[T]():\n    assert 0\n",
			});
			put(
				dir,
				".odin/config.json",
				JSON.stringify({ version: 1, facts: { python: "no/such/python" } }),
			);
			const { status, env } = sweepJson(dir);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.summary).toMatchObject({
				files: 1,
				tests: 0,
				unavailable_files: 1,
				unavailable_tests: 0,
			});
		},
		TIMEOUT,
	);

	it(
		"a venv python that cannot run is broken: each of its files listed, the counts adding up, uncertain",
		() => {
			const dir = repo({
				"tests/test_a.py": AGREES,
				"tests/test_b.py": "x = 1\n",
			});
			const fake = ".venv";
			put(dir, `${fake}/Scripts/python.exe`, Buffer.from([0x4d, 0x5a, 0, 0]));
			put(dir, `${fake}/bin/python`, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
			put(dir, `${fake}/pyvenv.cfg`, "home = /nowhere\n");
			const { status, env } = sweepJson(dir);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.summary).toMatchObject({
				compared: 0,
				agreed: 0,
				broken_files: 2,
				broken_tests: 1,
				venvs: [expect.objectContaining({ venv: fake, status: "broken" })],
			});
			expect(env.data.broken.map((b) => [b.path, b.tests])).toEqual([
				["tests/test_a.py", 1],
				["tests/test_b.py", 0],
			]);
		},
		TIMEOUT,
	);

	it(
		"only tracked test_*.py and *_test.py files under --root count; a pytest file setting is named",
		() => {
			const dir = repo({
				"api/tests/test_a.py": AGREES,
				"api/tests/b_test.py": AGREES,
				"api/tests/conftest.py": AGREES,
				"api/helpers.py": AGREES,
				"web/test_c.py": AGREES,
				"pyproject.toml": '[tool.pytest.ini_options]\ntestpaths = ["api"]\n',
			});
			put(dir, "api/tests/test_untracked.py", AGREES);
			const all = sweepJson(dir).env;
			expect(all.data.summary.files).toBe(3);
			expect(all.diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringMatching(
						/^pyproject\.toml sets testpaths: .*default pytest file patterns/,
					),
				]),
			);
			const api = sweepJson(dir, "--root", join(dir, "api")).env;
			expect(api.data.summary.files).toBe(2);
			put(dir, "a b[1]/tests/test_a.py", AGREES);
			put(dir, "a b1/tests/test_z.py", AGREES);
			git(dir, "add", "-A");
			const literal = sweepJson(dir, "--root", join(dir, "a b[1]")).env;
			expect(literal.data.summary.files).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a root outside any repository is broken, exit 2",
		() => {
			const run = sweep(tempDir("odin-facts-sweep-none-"), "--json");
			expect(run.status).toBe(2);
			expect(run.json()).toMatchObject({ status: "broken", data: null });
		},
		TIMEOUT,
	);
});

describe("--get reads the JSON envelope, never the readable text", () => {
	it(
		"--get verdict prints one value with the command's exit code",
		() => {
			const dir = repo({ "tests/test_a.py": AGREES });
			const plain = sweep(dir);
			const got = sweep(dir, "--get", "verdict");
			expect(got.status).toBe(plain.status);
			expect(got.stdout.trim()).toMatch(
				/^(acceptable|uncertain|changes-required)$/,
			);
		},
		TIMEOUT,
	);
});

describe("--out never writes into the swept repository or over a file", () => {
	const outRepo = () => repo({ "tests/test_a.py": AGREES });

	it(
		"a path in the working tree is refused, naming it; the tracked file is unchanged",
		() => {
			const dir = outRepo();
			const target = join(dir, "tests", "test_a.py");
			const run = sweep(dir, "--json", "--out", target);
			expect(run.status).toBe(2);
			expect(run.json().summary).toContain(target);
			expect(readFileSync(target, "utf-8")).toBe(AGREES);
		},
		TIMEOUT,
	);

	it(
		"a path in the git dir is refused",
		() => {
			const dir = outRepo();
			const target = join(dir, ".git", "sweep.jsonl");
			const run = sweep(dir, "--json", "--out", target);
			expect(run.status).toBe(2);
			expect(existsSync(target)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"a folder in the working tree whose name starts with two dots is still inside it",
		() => {
			const dir = outRepo();
			mkdirSync(join(dir, "..cache"));
			const target = join(dir, "..cache", "o.jsonl");
			const run = sweep(dir, "--json", "--out", target);
			expect(run.status).toBe(2);
			expect(existsSync(target)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"an existing file is refused unless --force",
		() => {
			const dir = outRepo();
			const out = join(tempDir("odin-facts-sweep-out-"), "kept.jsonl");
			writeFileSync(out, "keep\n");
			const refused = sweep(dir, "--json", "--out", out);
			expect(refused.status).toBe(2);
			expect(refused.json().summary).toContain("--force");
			expect(readFileSync(out, "utf-8")).toBe("keep\n");
			const forced = sweep(dir, "--json", "--out", out, "--force");
			expect(forced.status).toBe(0);
			expect(readFileSync(out, "utf-8")).toContain('"kind":"summary"');
		},
		TIMEOUT,
	);
});
