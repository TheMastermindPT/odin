// tests/facts-python-find.test.mjs: which Python the facts adapter runs
// (skills/_shared/facts/python-find.mjs), looked up from a test file's folder, in order:
// the `.odin/config.json` `facts.python` entry; `VIRTUAL_ENV`; `.venv` then `venv` in the
// folder and each folder above it up to the root; Poetry's venv folder
// (`POETRY_VIRTUALENVS_PATH`, else `<cache-dir>/virtualenvs`) for a `[tool.poetry]`
// project; uv's `UV_PROJECT_ENVIRONMENT`; then `python3`, `python` and `py -3` on PATH.
// Every venv candidate must be uncommitted, hold a `pyvenv.cfg` and resolve to an
// interpreter binary inside it or its `home`; a PATH interpreter is no venv, so it only
// has to be a binary. A candidate that fails is skipped and named in the reason of the
// one chosen; an explicit config entry that fails is final. No interpreter is run here:
// the pythons are files that start like binaries.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findInterpreter } from "../skills/_shared/facts/python-find.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { bareVenv, itPython } from "./helpers/real-python.mjs";
import { scaled } from "./helpers/timeout.mjs";

const MZ = Buffer.from([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0]);
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]);
const WINDOWS = process.platform === "win32";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const temp = (name) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), `odin-find-${name}-`)));
	dirs.push(dir);
	return dir;
};

const put = (dir, path, body) => {
	mkdirSync(dirname(join(dir, path)), { recursive: true });
	writeFileSync(join(dir, path), body);
};

/** A venv at `dir/at` whose pythons start like binaries. */
const venvAt = (dir, at) => {
	put(dir, `${at}/Scripts/python.exe`, MZ);
	put(dir, `${at}/bin/python`, ELF);
	put(dir, `${at}/pyvenv.cfg`, "home = /nowhere\n");
};

/** A PATH folder holding the programs `names`, each a binary unless `script` names it. */
const pathFolder = (names, { script = [] } = {}) => {
	const dir = temp("path");
	for (const name of names) {
		const body = script.includes(name) ? "#!/bin/sh\n" : MZ;
		put(dir, WINDOWS ? `${name}.exe` : name, body);
	}
	return dir;
};

const repo = () => {
	const dir = temp("repo");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	return dir;
};

const envOf = (over) => ({
	PATH: "",
	PATHEXT: ".COM;.EXE",
	LOCALAPPDATA: join(tmpdir(), "odin-find-no-cache"),
	XDG_CACHE_HOME: join(tmpdir(), "odin-find-no-cache"),
	...over,
});

const find = (root, folder, env, configured) =>
	findInterpreter({ root, folder, env: envOf(env), configured });

const slash = (path) => path.replaceAll("\\", "/");

describe("B4: the order a Python is looked up in", () => {
	it("an explicit facts.python entry comes first, and is final when it cannot run", () => {
		const dir = repo();
		venvAt(dir, ".venv");
		put(dir, "tools/py/python.exe", MZ);
		expect(find(dir, "tests", {}, "tools/py/python.exe")).toMatchObject({
			how: "config",
			venv: null,
			args: [],
			why: "facts.python in .odin/config.json",
		});
		const missing = find(dir, "tests", {}, "tools/none/python.exe");
		expect(missing.python).toBeUndefined();
		expect(missing.why).toMatch(
			/^facts\.python tools\/none\/python\.exe not run: /,
		);
	});

	it("VIRTUAL_ENV comes before a .venv in the folders", () => {
		const dir = repo();
		venvAt(dir, ".venv");
		const active = temp("active");
		venvAt(active, "env");
		const found = find(dir, "tests", { VIRTUAL_ENV: join(active, "env") });
		expect(found).toMatchObject({ how: "VIRTUAL_ENV", args: [] });
		expect(slash(found.python)).toContain("/env/");
	});

	it("the nearest folder wins; in one folder .venv comes before venv", () => {
		const dir = repo();
		venvAt(dir, ".venv");
		venvAt(dir, "api/venv");
		expect(find(dir, "api/tests", {})).toMatchObject({
			how: "venv",
			venv: "api/venv",
		});
		venvAt(dir, "api/.venv");
		expect(find(dir, "api/tests", {})).toMatchObject({ venv: "api/.venv" });
		expect(find(dir, "web", {})).toMatchObject({ venv: ".venv" });
	});

	it("a Poetry project's venv in POETRY_VIRTUALENVS_PATH is used", () => {
		const dir = repo();
		put(dir, "pyproject.toml", '[tool.poetry]\nname = "Demo_App"\n');
		const store = temp("poetry");
		venvAt(store, "demo-app-AbCdEfGh-py3.12");
		venvAt(store, "other-XyXyXyXy-py3.12");
		const found = find(dir, "tests", { POETRY_VIRTUALENVS_PATH: store });
		expect(found).toMatchObject({ how: "poetry" });
		expect(slash(found.python)).toContain("/demo-app-AbCdEfGh-py3.12/");
	});

	it("uv's UV_PROJECT_ENVIRONMENT, relative to the project, is used", () => {
		const dir = repo();
		put(dir, "svc/pyproject.toml", '[project]\nname = "svc"\n');
		venvAt(dir, "svc/envs/uv");
		expect(
			find(dir, "svc/tests", { UV_PROJECT_ENVIRONMENT: "envs/uv" }),
		).toMatchObject({ how: "uv", venv: "svc/envs/uv" });
	});

	it("PATH last: python3, then python, then py -3; a script is skipped", () => {
		const dir = repo();
		const scripts = pathFolder(["python3", "python"], { script: ["python3"] });
		const found = find(dir, "tests", { PATH: scripts });
		expect(found).toMatchObject({ how: "PATH", venv: null, args: [] });
		expect(slash(found.python)).toMatch(/\/python(\.exe)?$/);
		expect(found.why).toMatch(/^python on PATH/);
		expect(found.why).toMatch(/python3 .*is not an interpreter binary/);
		const launcher = pathFolder(["py"]);
		expect(find(dir, "tests", { PATH: launcher })).toMatchObject({
			how: "PATH",
			args: ["-3"],
		});
	});

	it("none anywhere: no interpreter, with every reason", () => {
		const found = find(repo(), "tests", {});
		expect(found.python).toBeUndefined();
		expect(found.why).toMatch(/^no Python interpreter: /);
		expect(found.why).toMatch(/no python3, python or py on PATH/);
	});
});

describe("B4: the safety rules hold for every venv candidate", () => {
	it("a committed .venv is skipped, named in the reason of the PATH python chosen", () => {
		const dir = repo();
		venvAt(dir, ".venv");
		execFileSync("git", ["add", "-f", ".venv"], { cwd: dir });
		const found = find(dir, "tests", { PATH: pathFolder(["python"]) });
		expect(found.how).toBe("PATH");
		expect(found.why).toMatch(/\.venv is committed to the repository/);
	});

	it("a venv python that is a script, or a venv with no pyvenv.cfg, is skipped", () => {
		const dir = repo();
		put(dir, ".venv/Scripts/python.exe", "#!/bin/sh\n");
		put(dir, ".venv/bin/python", "#!/bin/sh\n");
		put(dir, ".venv/pyvenv.cfg", "home = /nowhere\n");
		put(dir, "venv/Scripts/python.exe", MZ);
		put(dir, "venv/bin/python", ELF);
		const found = find(dir, "tests", {});
		expect(found.python).toBeUndefined();
		expect(found.why).toMatch(/is not an interpreter binary/);
		expect(found.why).toMatch(/no pyvenv\.cfg in venv/);
	});

	it("VIRTUAL_ENV pointing at a folder with no venv is skipped", () => {
		const dir = repo();
		venvAt(dir, ".venv");
		const found = find(dir, "tests", { VIRTUAL_ENV: temp("empty") });
		expect(found).toMatchObject({ how: "venv", venv: ".venv" });
		expect(found.why).toMatch(/skipped: VIRTUAL_ENV .*: no python in it/);
	});
});

describe("a real venv", () => {
	itPython(
		"its python, maybe a link to its base interpreter, passes the checks",
		() => {
			const venv = bareVenv();
			try {
				execFileSync("git", ["init", "-q"], { cwd: venv.dir });
				expect(find(venv.dir, "", {})).toMatchObject({
					how: "venv",
					venv: ".venv",
				});
			} finally {
				venv.remove();
			}
		},
		scaled(60_000),
	);
});
