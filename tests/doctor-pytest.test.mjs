// tests/doctor-pytest.test.mjs: `odin doctor`'s note on a pytest suite that can only use one
// core: `suite.command` runs pytest, and pytest-xdist is not installed or no `-n` asks it for
// more processes. The note says how to change that and to compare first, since tests that
// share files can fail when they run at once. It is information: never a check, never in
// the verdict. Nothing of the project is run: its files and its venv are only read.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { envelopeSchema, toEnvelope } from "../src/contract.ts";
import { doctorCommand, runDoctor } from "../src/doctor.ts";
import { cleanupZoo, zooRepo } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";

afterEach(cleanupZoo);

const COMPARE =
	"Tests that share files, a port or a database can fail when they run at once, so run the suite both ways and compare the results before you save it.";

/** A Python repository whose suite is `command`, with `files` and, unless `xdist` is null,
    a `.venv` that holds pytest-xdist or not. */
const pythonRepo = ({ command, xdist = null, files = {} }) => {
	const repo = zooRepo(undefined, { longpaths: true });
	repo.put(".gitignore", ".venv/\n");
	repo.put("tests/test_a.py", "def test_a():\n    pass\n");
	if (command !== undefined)
		repo.put(
			".odin/config.json",
			JSON.stringify({ version: 1, suite: { command } }),
		);
	if (xdist !== null) {
		repo.put(".venv/Scripts/python.exe", "");
		const site = join(repo.dir, ".venv", "Lib", "site-packages");
		mkdirSync(join(site, xdist ? "xdist" : "pytest"), { recursive: true });
	}
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	repo.commit("base");
	return repo;
};

const resultOf = (repo, env = {}) => runDoctor({ cwd: repo.dir, env });

/** Doctor's note for such a repository, or undefined. */
const noteOf = (setup, env) => resultOf(pythonRepo(setup), env).data.notes[0];

describe("odin doctor: a pytest suite on one core", () => {
	it("no pytest-xdist and no -n: how to install it, the command to use, and to compare first", () => {
		const repo = pythonRepo({
			command: ["uv", "run", "pytest", "-q"],
			xdist: false,
			files: { "uv.lock": "" },
		});
		const result = resultOf(repo);
		const note = `pytest: suite.command can only use one core: pytest-xdist is not installed in .venv and nothing sets -n. To use more, run \`uv add --dev pytest-xdist\`, then set suite.command in .odin/config.json to ["uv","run","pytest","-n","auto","-q"]. ${COMPARE}`;
		expect(result.data.notes).toEqual([note]);
		expect(result.data.lines).toContain(`info    ${note}`);
		const { envelope } = toEnvelope(doctorCommand, result);
		expect(validate(envelope, envelopeSchema(doctorCommand))).toEqual([]);
	});

	it("pytest-xdist installed and no -n: only the command", () => {
		expect(noteOf({ command: ["pytest"], xdist: true })).toBe(
			`pytest: suite.command can only use one core: nothing sets -n. To use more, set suite.command in .odin/config.json to ["pytest","-n","auto"]. ${COMPARE}`,
		);
	});

	it("-n without pytest-xdist: only the install", () => {
		const command = [".venv/Scripts/pytest.exe", "-n", "4"];
		expect(noteOf({ command, xdist: false })).toBe(
			`pytest: suite.command can only use one core: pytest-xdist is not installed in .venv. To use more, run \`.venv/Scripts/python.exe -m pip install pytest-xdist\`. ${COMPARE}`,
		);
	});

	it("no venv to look in: says that -n needs pytest-xdist, never that it is missing", () => {
		const note = noteOf({ command: ["python", "-m", "pytest"] });
		expect(note).toContain("nothing sets -n.");
		expect(note).toContain(
			'install pytest-xdist if it is not there, then set suite.command in .odin/config.json to ["python","-m","pytest","-n","auto"]',
		);
		expect(note).not.toContain("not installed");
		expect(noteOf({ command: ["pytest", "-n", "auto"] })).toBeUndefined();
	});

	it("a poetry project installs it with poetry", () => {
		const files = { "poetry.lock": "" };
		expect(
			noteOf({ command: ["poetry", "run", "pytest"], xdist: false, files }),
		).toContain("`poetry add --group dev pytest-xdist`");
	});

	it.each([
		[["pytest", "-n", "0", "-q"]],
		[["pytest", "-n1", "-q"]],
		[["pytest", "--numprocesses=0", "-q"]],
	])("%j asks for one process: the command to use replaces it", (command) => {
		const note = noteOf({ command, xdist: true });
		expect(note).toContain("-n asks for one process.");
		expect(note).toContain('to ["pytest","-n","auto","-q"]');
	});

	it.each([
		[["pytest", "-n", "auto"]],
		[["pytest", "-n4"]],
		[["pytest", "-qn", "4"]],
		[["pytest", "--numprocesses", "logical"]],
		[["pytest", "--numprocesses=8"]],
		[["pytest", "--tx", "4*popen", "--dist=load"]],
		[[".venv/Scripts/pytest.exe", "-n", "auto"]],
	])("%j with pytest-xdist gives no note", (command) => {
		expect(noteOf({ command, xdist: true })).toBeUndefined();
	});

	it.each([
		["pytest.ini", "[pytest]\naddopts = -q -n auto\n"],
		[
			"pytest.ini",
			"[pytest]\naddopts =\n    -q\n    -n 4\ntestpaths = tests\n",
		],
		[
			"pyproject.toml",
			'[tool.pytest.ini_options]\naddopts = "-q --numprocesses=auto"\n',
		],
		[
			"pyproject.toml",
			'[tool.pytest.ini_options]\naddopts = [\n  "-q",\n  "-n", "auto",\n]\n',
		],
	])("addopts in %s that sets -n gives no note", (file, text) => {
		const setup = { command: ["pytest"], xdist: true, files: { [file]: text } };
		expect(noteOf(setup)).toBeUndefined();
	});

	it("a commented -n in addopts does not count; PYTEST_ADDOPTS does", () => {
		const files = {
			"pytest.ini": "[pytest]\naddopts = -q\n    # -n auto\n",
		};
		const setup = { command: ["pytest"], xdist: true, files };
		expect(noteOf(setup)).toContain("nothing sets -n.");
		expect(noteOf(setup, { PYTEST_ADDOPTS: "-n auto" })).toBeUndefined();
	});

	it("uv run --with pytest-xdist has it, whatever the venv holds", () => {
		const command = ["uv", "run", "--with", "pytest-xdist", "pytest"];
		const note = noteOf({ command, xdist: false });
		expect(note).toContain("nothing sets -n. To use more, set suite.command");
	});

	it.each([
		["no suite.command", undefined],
		["another runner", ["pnpm", "test"]],
		["a package named pytest", ["uv", "run", "--with", "pytest", "tox"]],
		["a script", ["python", "tools/run.py", "--runner", "pytest", "-j", "8"]],
		["a container", ["docker", "compose", "run", "app", "pytest"]],
		["coverage", ["uv", "run", "coverage", "run", "-m", "pytest"]],
		["another folder", ["uv", "run", "--directory", "api", "pytest"]],
		["another config file", ["pytest", "-c", "ci/pytest.ini"]],
		["another config file, long", ["pytest", "--config-file=ci/pytest.ini"]],
		["pytest-parallel", ["pytest", "--workers", "4"]],
		["xdist turned off", ["uv", "run", "pytest", "-p", "no:xdist"]],
		["a pytest from PATH, which may have it", ["pytest", "-n", "4"]],
	])("%s gives no note", (_name, command) => {
		expect(noteOf({ command, xdist: false })).toBeUndefined();
	});

	it("tests in a folder with a pytest config of its own give no note", () => {
		const files = { "api/pytest.ini": "[pytest]\naddopts = -n auto\n" };
		const command = ["pytest", "api/tests/test_a.py::test_a"];
		expect(noteOf({ command, files })).toBeUndefined();
		expect(noteOf({ command })).toContain("nothing sets -n.");
	});

	it.each([
		[["python", "-m", "pytest"]],
		[["py", "-3", "-m", "pytest"]],
		[["uv", "run", "--frozen", "--group", "test", "pytest"]],
		[["uv", "run", "python", "-m", "pytest"]],
		[["poetry", "run", "pytest"]],
		[["pdm", "run", "pytest"]],
		[["hatch", "run", "pytest"]],
	])("%j is read as pytest", (command) => {
		expect(noteOf({ command })).toContain("nothing sets -n.");
	});

	it("an invalid config gives no note, only its problem", () => {
		const files = { ".odin/config.json": "{ nope" };
		expect(noteOf({ command: ["pytest"], files })).toBeUndefined();
	});

	it("never changes the verdict, the exit code or a check", () => {
		const repo = pythonRepo({ command: ["pytest"], xdist: false });
		const noted = resultOf(repo);
		mkdirSync(join(repo.dir, ".venv", "Lib", "site-packages", "xdist"));
		const quiet = resultOf(repo, { PYTEST_ADDOPTS: "-n auto" });
		expect(noted.data.notes).toHaveLength(1);
		expect(quiet.data.notes).toEqual([]);
		expect(noted.verdict).toBe(quiet.verdict);
		expect(noted.exitCode).toBe(quiet.exitCode);
		expect(noted.data.checks).toEqual(quiet.data.checks);
	});
});
