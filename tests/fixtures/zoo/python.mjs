// tests/fixtures/zoo/python.mjs — Python projects for zoo repositories, made the way uv
// makes them: a `src/` package with a pyproject.toml (uv_build backend), a `.venv` made
// by `uv venv`, real pytest installed into it and, for an editable install, the project
// itself (`uv pip install -e .`, which writes a `.pth` naming the checkout's `src/`).
// Needs uv and a Python uv can use; pythonToolchain says when they are missing, so a
// case skips naming why. With ODIN_ZOO_REQUIRE_PYTHON=1 (CI) a missing toolchain is an
// error instead, so a CI runner never skips these cases silently.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEMP_PREFIX } from "../../../skills/_shared/odin-temp.mjs";
import { realPath } from "../../../skills/_shared/real-path.mjs";
import { withEnv, zooRepo } from "./repo.mjs";

const PYTEST = "pytest>=8,<10";

/** uv with this process's environment minus an active virtualenv (it would redirect
    uv), its parallelism kept low: the test suite already runs a worker per core. */
const uv = (cwd, args) =>
	spawnSync("uv", args, {
		cwd,
		encoding: "utf-8",
		timeout: 300_000,
		env: withEnv({
			VIRTUAL_ENV: undefined,
			UV_NO_PROGRESS: "1",
			UV_CONCURRENT_DOWNLOADS: "2",
			UV_CONCURRENT_INSTALLS: "1",
			UV_CONCURRENT_BUILDS: "1",
		}),
	});

/** `{ ok: true }` when uv and a Python it can use are here, else `{ unavailable: why }`;
    throws instead when ODIN_ZOO_REQUIRE_PYTHON=1. */
export const pythonToolchain = () => {
	const why = (() => {
		const version = uv(process.cwd(), ["--version"]);
		if (version.error || version.status !== 0) return "uv is not on PATH";
		const python = uv(process.cwd(), ["python", "find"]);
		if (python.status !== 0)
			return `uv finds no Python: ${python.stderr.trim().split("\n")[0]}`;
		return undefined;
	})();
	if (why === undefined) return { ok: true };
	if (process.env.ODIN_ZOO_REQUIRE_PYTHON === "1")
		throw new Error(`ODIN_ZOO_REQUIRE_PYTHON=1 but ${why}`);
	return { unavailable: `unavailable: ${why}` };
};

/** Writes the project files of package `name` into `repo`: pyproject.toml, an empty
    `src/<name>/__init__.py` and a `.gitignore` for `.venv/`. */
export const uvProject = (repo, name) => {
	repo.put(
		"pyproject.toml",
		[
			"[project]",
			`name = "${name}"`,
			'version = "0.1.0"',
			'requires-python = ">=3.9"',
			"",
			"[build-system]",
			'requires = ["uv_build>=0.8,<1"]',
			'build-backend = "uv_build"',
			"",
		].join("\n"),
	);
	repo.put(`src/${name}/__init__.py`, "");
	repo.put(".gitignore", ".venv/\n");
};

/** The `.venv` python of the repository at `dir`. */
export const venvPython = (dir) =>
	process.platform === "win32"
		? join(dir, ".venv", "Scripts", "python.exe")
		: join(dir, ".venv", "bin", "python");

/** Makes `dir`'s `.venv` with uv and installs pytest, plus the project in `dir` as an
    editable install when `editable`. Throws with uv's message when a step fails. */
export const uvVenv = (dir, { editable = false } = {}) => {
	const step = (args) => {
		const res = uv(dir, args);
		if (res.error || res.status !== 0)
			throw new Error(`uv ${args.join(" ")}: ${res.error ?? res.stderr}`);
	};
	step(["venv", "--quiet", ".venv"]);
	const python = venvPython(dir);
	step(["pip", "install", "--quiet", "--python", python, PYTEST]);
	if (editable)
		step(["pip", "install", "--quiet", "--python", python, "--editable", "."]);
	return python;
};

/** A `.venv` with pytest only, made once and shared by projects that need nothing of
    their own in it (no editable install), so a run of several cases makes one venv.
    Its folder is not the zoo's: call `remove()` when done (afterAll). When making the
    venv fails, the folder is removed before the error is rethrown, so a failed install
    never leaks it (S3-7). `make` makes the venv in a folder (uvVenv; a test can fail it). */
export const sharedPytestVenv = ({ make = uvVenv } = {}) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), `${TEMP_PREFIX.zoo}venv-`)));
	try {
		make(dir);
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
	return {
		dir,
		remove: () => rmSync(dir, { recursive: true, force: true }),
	};
};

/** A uv project of package `name` (uvProject) with a base commit, then a slice commit
    writing `slice` (`{ path: text }`); its `.venv` is made after the slice commit, as the
    developer's checkout holds the slice, editable when `editable`, or linked to the
    shared `venv` (sharedPytestVenv's) when one is given. Returns the repository, both
    revisions and the venv's python. */
export const uvSlice = ({ name, slice, editable = false, venv }) => {
	const repo = zooRepo();
	uvProject(repo, name);
	const base = repo.commit("base");
	for (const [path, text] of Object.entries(slice)) repo.put(path, text);
	const candidate = repo.commit("slice");
	if (venv)
		symlinkSync(join(venv.dir, ".venv"), join(repo.dir, ".venv"), "junction");
	const python = venv ? venvPython(repo.dir) : uvVenv(repo.dir, { editable });
	return { repo, base, candidate, python };
};

/** Where `module` loads from in `python`, run from `cwd` with no PYTHONPATH. */
export const moduleFile = (python, module, cwd) => {
	const res = spawnSync(
		python,
		["-c", `import ${module}; print(${module}.__file__)`],
		{ cwd, encoding: "utf-8", env: withEnv({ PYTHONPATH: undefined }) },
	);
	if (res.status !== 0) throw new Error(`import ${module}: ${res.stderr}`);
	return res.stdout.trim();
};
