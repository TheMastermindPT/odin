// tests/facts-shadow.test.mjs: the text scanner in shadow beside the Python facts
// adapter, which decides (skills/_shared/facts/shadow.mjs). With `facts.shadow` on, the
// slice preflight hands the shadow every Python test it located (file, test, text); the
// shadow places each with locateTest and compares it with the adapter's facts, one
// interpreter call per venv, the interpreter looked up from each test file's folder. Each
// disagreement, unsure or broken answer is one line of
// `<git-common-dir>/odin/facts-shadow.jsonl`, followed by one summary line naming the
// interpreters used. The preflight's output never changes with it. Off, nothing is
// written. Cases that need a real Python skip, naming why, without one.

import { execFileSync, spawnSync } from "node:child_process";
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
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runFactsShadow } from "../skills/_shared/facts/shadow.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { bareVenv, itPython, REAL_PYTHON } from "./helpers/real-python.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFLIGHT = join(ROOT, "skills/_shared/slice-preflight.mjs");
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

/** An empty git repository, its `.venv` linked to the shared real one when `python`. */
const repo = ({ python = false } = {}) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-facts-shadow-")));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	git(dir, "config", "core.autocrlf", "false");
	if (python)
		symlinkSync(join(venv.dir, ".venv"), join(dir, ".venv"), "junction");
	return dir;
};

/** A `.venv` under `folder` whose pythons start like binaries and pass the trust checks;
    never run (the spawn is faked). */
const fakeVenv = (dir, folder = "") => {
	const at = (path) => (folder ? `${folder}/${path}` : path);
	put(dir, at(".venv/Scripts/python.exe"), Buffer.from([0x4d, 0x5a, 0, 0]));
	put(dir, at(".venv/bin/python"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
	put(dir, at(".venv/pyvenv.cfg"), "home = /nowhere\n");
};

/** A spawn that answers every source it is sent with empty facts, counting its calls. */
const emptyFacts = () => {
	const calls = [];
	const spawn = (python, _args, options) => {
		calls.push(python);
		const { sources } = JSON.parse(options.input);
		const files = Object.fromEntries(
			sources.map(({ key }) => [
				key,
				{ status: "ok", defs: [], classes: [], module_marks: [] },
			]),
		);
		return {
			status: 0,
			stdout: `${JSON.stringify({ status: "ok", python: "3.12.0", files })}\n`,
			stderr: "",
		};
	};
	return { spawn, calls };
};

// An environment with no Python on PATH and no active venv.
const NO_PATH = { PATH: "" };

const LOG = (dir) => join(dir, ".git", "odin", "facts-shadow.jsonl");
const logOf = (dir) =>
	readFileSync(LOG(dir), "utf-8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

const SKIPPED_CLASS = [
	"import pytest",
	"",
	"@pytest.mark.skip",
	"class TestA:",
	"    @pytest.mark.parametrize('n', [1])",
	"    def test_a(self, n):",
	"        assert n",
	"",
].join("\n");

// A line at column 0 inside a triple-quoted string ends the scanner's test early.
const COLUMN_ZERO = [
	"def test_b():",
	'    s = """',
	"x",
	'"""',
	"    assert s",
	"",
].join("\n");

const BROKEN = ["def test_ok():", "    pass", "def test_bad(:", ""].join("\n");

/** Hands the shadow the located tests `asks` (`[path, text, title]`). */
const shadowRun = (dir, asks, options = {}) =>
	runFactsShadow(
		{ root: dir, ...options },
		asks.map(([path, source, title]) => ({ path, source, title })),
	);

describe("the adapter beside the scanner (real Python)", () => {
	itPython(
		"B1: a test both place alike adds no disagreement, only the summary",
		() => {
			const dir = repo({ python: true });
			shadowRun(dir, [["tests/test_a.py", SKIPPED_CLASS, "TestA::test_a"]]);
			const log = logOf(dir);
			expect(log).toHaveLength(1);
			expect(log[0]).toMatchObject({
				kind: "summary",
				status: "ok",
				calls: 1,
				sources: 1,
				compared: 1,
				agreed: 1,
				disagreed: 0,
				venvs: [
					expect.objectContaining({ venv: ".venv", status: "ok", calls: 1 }),
				],
			});
		},
		TIMEOUT,
	);

	itPython(
		"B2: a test the scanner ends early is one disagreement line; the scanner still decides",
		() => {
			const dir = repo({ python: true });
			shadowRun(dir, [["tests/test_x.py", COLUMN_ZERO, "test_b"]]);
			const [line, summary] = logOf(dir);
			expect(line).toMatchObject({
				kind: "disagreement",
				zone: "test-range",
				path: "tests/test_x.py",
				test: "test_b",
				scanner: { found: true, lines: [1, 2], skipped: false },
				adapter: {
					status: "ok",
					value: { found: true, lines: [1, 5], skipped: false },
				},
			});
			expect(line.blob).toMatch(/^[0-9a-f]{40}$/);
			expect(line.odin).toMatch(/^\d+\.\d+\.\d+/);
			expect(summary).toMatchObject({
				kind: "summary",
				agreed: 0,
				disagreed: 1,
			});
		},
		TIMEOUT,
	);

	itPython(
		"B5: a file Python cannot parse is a broken line with its line and version, never absent",
		() => {
			const dir = repo({ python: true });
			shadowRun(dir, [["tests/test_b.py", BROKEN, "test_ok"]]);
			const [line, summary] = logOf(dir);
			expect(line).toMatchObject({ kind: "broken", path: "tests/test_b.py" });
			expect(line.adapter.why).toMatch(
				/^SyntaxError line 3 \(Python 3\.\d+\)$/,
			);
			expect(summary).toMatchObject({ agreed: 0, broken: 1 });
		},
		TIMEOUT,
	);

	itPython(
		"B7: tests in three files, asked on both sides, make one call",
		() => {
			const dir = repo({ python: true });
			const files = ["a", "b", "c"].map((name) => [
				`tests/test_${name}.py`,
				`def test_${name}():\n    pass\n`,
				`test_${name}`,
			]);
			shadowRun(dir, [...files, ...files]);
			const [summary] = logOf(dir);
			expect(summary).toMatchObject({
				calls: 1,
				sources: 3,
				compared: 3,
				agreed: 3,
			});
			expect(summary.ms).toBeGreaterThan(0);
		},
		TIMEOUT,
	);
});

describe("unsure is never agreement", () => {
	it("B3: no .venv python is an unavailable summary; nothing agrees and nothing is spawned", () => {
		const dir = repo();
		let spawned = 0;
		shadowRun(dir, [["tests/test_a.py", SKIPPED_CLASS, "TestA::test_a"]], {
			env: NO_PATH,
			spawn: () => {
				spawned++;
				return { status: 0 };
			},
		});
		expect(spawned).toBe(0);
		const [summary] = logOf(dir);
		expect(summary).toMatchObject({
			kind: "summary",
			status: "unavailable",
			calls: 0,
			sources: 1,
			compared: 0,
			agreed: 0,
		});
		expect(summary.why).toMatch(/^no Python interpreter: /);
	});

	it("B4: a crashed interpreter is a broken summary; nothing agrees", () => {
		const dir = repo();
		fakeVenv(dir);
		shadowRun(dir, [["tests/test_a.py", SKIPPED_CLASS, "TestA::test_a"]], {
			spawn: () => ({ status: 1, stdout: "", stderr: "Segmentation fault\n" }),
		});
		const [summary] = logOf(dir);
		expect(summary).toMatchObject({
			status: "broken",
			why: "python exited 1: Segmentation fault",
			calls: 1,
			compared: 0,
			agreed: 0,
		});
	});

	it("B4: unreadable JSON is a broken summary", () => {
		const dir = repo();
		fakeVenv(dir);
		shadowRun(dir, [["tests/test_a.py", SKIPPED_CLASS, "TestA::test_a"]], {
			spawn: () => ({ status: 0, stdout: "{not json\n", stderr: "" }),
		});
		expect(logOf(dir)[0]).toMatchObject({
			status: "broken",
			why: "python printed no readable JSON",
			agreed: 0,
		});
	});

	it("a file the answer leaves out is a broken line for that file; the summary is still written", () => {
		const dir = repo();
		fakeVenv(dir);
		shadowRun(dir, [["tests/test_a.py", SKIPPED_CLASS, "TestA::test_a"]], {
			spawn: () => ({
				status: 0,
				stdout: '{"status":"ok","python":"3.12.0","files":{}}\n',
				stderr: "",
			}),
		});
		const [line, summary] = logOf(dir);
		expect(line).toMatchObject({
			kind: "broken",
			path: "tests/test_a.py",
			adapter: { status: "broken", why: "the answer left this file out" },
		});
		expect(summary).toMatchObject({ kind: "summary", agreed: 0, broken: 1 });
	});

	it("a run that places no Python test writes nothing", () => {
		const dir = repo();
		shadowRun(dir, [["tests/a.test.mjs", 'it("t", () => {});\n', "t"]]);
		expect(existsSync(LOG(dir))).toBe(false);
	});
});

describe("one call per .venv, each looked up from the test file's folder", () => {
	it("two projects with their own venvs make two calls; a test with no venv is unavailable, never agreed", () => {
		const dir = repo();
		fakeVenv(dir, "api");
		fakeVenv(dir, "web");
		const { spawn, calls } = emptyFacts();
		shadowRun(
			dir,
			[
				["api/tests/test_a.py", "def test_a():\n    pass\n", "test_a"],
				["api/tests/test_b.py", "def test_b():\n    pass\n", "test_b"],
				["web/tests/test_c.py", "def test_c():\n    pass\n", "test_c"],
				["tools/test_d.py", "def test_d():\n    pass\n", "test_d"],
			],
			{ spawn, env: NO_PATH },
		);
		expect(calls).toHaveLength(2);
		expect(calls.map((c) => c.replaceAll("\\", "/"))).toEqual([
			expect.stringContaining("api/.venv/"),
			expect.stringContaining("web/.venv/"),
		]);
		const summary = logOf(dir).at(-1);
		expect(summary).toMatchObject({
			kind: "summary",
			status: "unavailable",
			calls: 2,
			sources: 4,
			compared: 3,
			agreed: 0,
		});
		expect(summary.venvs).toEqual([
			expect.objectContaining({ venv: "api/.venv", status: "ok", sources: 2 }),
			expect.objectContaining({ venv: "web/.venv", status: "ok", sources: 1 }),
			expect.objectContaining({
				venv: null,
				status: "unavailable",
				sources: 1,
				compared: 0,
			}),
		]);
	});
});

// ---- the slice preflight, on and off ----

const BRIEF = [
	"## Next Slice",
	"",
	"### Test Contract: s1",
	"",
	"- **Behavior B1**: b does a thing.",
	"  - Test: `test_b` in `tests/test_x.py`",
	"  - Expected red: none - refactor pin",
	"",
].join("\n");

// A refactor pin is placed by locateTest at the candidate (refactor-pins.mjs).
/** A repository whose slice commit adds tests/test_x.py. `run(config)` runs the
    preflight CLI on it with `config` written as the untracked `.odin/config.json`, or
    with none, so every run reads the same commits. */
const preflightRepo = ({ python = false } = {}) => {
	const dir = repo({ python });
	put(dir, ".gitignore", ".venv\n.odin/\n");
	put(dir, "README.md", "base\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	const base = git(dir, "rev-parse", "HEAD");
	put(dir, "tests/test_x.py", COLUMN_ZERO);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "slice");
	const candidate = git(dir, "rev-parse", "HEAD");
	const outside = mkdtempSync(join(tmpdir(), "odin-facts-brief-"));
	dirs.push(outside);
	put(outside, "brief.md", BRIEF);
	const args = [
		PREFLIGHT,
		"--artifact",
		join(outside, "brief.md"),
		"--slice",
		"s1",
		"--base",
		base,
		"--candidate",
		candidate,
	];
	const run = (config) => {
		rmSync(join(dir, ".odin"), { recursive: true, force: true });
		if (config) put(dir, ".odin/config.json", JSON.stringify(config));
		const res = spawnSync(process.execPath, args, {
			cwd: dir,
			encoding: "utf-8",
		});
		return { status: res.status, stdout: res.stdout, stderr: res.stderr };
	};
	return { dir, run };
};

const shadow = (on) => ({ version: 1, facts: { shadow: on } });
const NO_PYTHON = "no/such/python";
const noPython = (facts) => ({
	version: 1,
	facts: { ...facts, python: NO_PYTHON },
});

describe("B6: the preflight's output is the same, shadow on or off", () => {
	it(
		"off or left out: byte-identical output and no log; on: the same output, an unavailable summary (no Python)",
		() => {
			const r = preflightRepo();
			const none = r.run(noPython({}));
			expect(none.status).toBe(0);
			expect(none.stdout).toContain(
				"rerun-pin: pytest tests/test_x.py::test_b",
			);
			expect(r.run(noPython({ shadow: false }))).toEqual(none);
			expect(existsSync(LOG(r.dir))).toBe(false);
			expect(r.run(noPython({ shadow: true }))).toEqual(none);
			expect(logOf(r.dir)).toEqual([
				expect.objectContaining({
					kind: "summary",
					status: "unavailable",
					calls: 0,
					agreed: 0,
				}),
			]);
		},
		TIMEOUT,
	);

	itPython(
		"on with Python: the same output, the disagreement logged",
		() => {
			const r = preflightRepo({ python: true });
			const off = r.run(shadow(false));
			expect(r.run(shadow(true))).toEqual(off);
			const log = logOf(r.dir);
			expect(log.at(-1)).toMatchObject({
				status: "ok",
				calls: 1,
				venvs: [expect.objectContaining({ venv: ".venv" })],
			});
			expect(log[0]).toMatchObject({
				kind: "disagreement",
				path: "tests/test_x.py",
				scanner: { lines: [1, 2] },
				adapter: { value: { lines: [1, 5] } },
			});
		},
		TIMEOUT,
	);
});
