// facts/python-find.mjs: which Python the facts adapter runs for a test file, looked up
// from the file's folder, the first usable one in this order:
//
//   1. `.odin/config.json` `facts.python` (a path, from the repository root). Final: one
//      that cannot run is no interpreter, never a reason to try the next.
//   2. `VIRTUAL_ENV`, the venv a shell activated.
//   3. `.venv`, then `venv`, in the folder and in each folder above it up to the root.
//   4. Poetry: for the nearest `pyproject.toml` with a `[tool.poetry]` table, its venv in
//      `POETRY_VIRTUALENVS_PATH`, else `<cache-dir>/virtualenvs` (`POETRY_CACHE_DIR`, else
//      the per-OS default its configuration docs give), named `<name>-<hash>-py<version>`.
//   5. uv: `UV_PROJECT_ENVIRONMENT`, from the nearest `pyproject.toml`'s folder when
//      relative (uv's own default is the `.venv` of step 3).
//   6. `python3`, `python`, then `py -3` on PATH.
//
// A venv candidate runs only when it is a real interpreter: the venv is not committed to
// the repository (a committed one is anyone's code), it has a `pyvenv.cfg`, and the python
// resolves inside the venv or the `home` folder its `pyvenv.cfg` names, to a binary (ELF,
// PE or Mach-O), never a script. A PATH interpreter is no venv: it only has to resolve to
// a binary. A candidate that fails is skipped, and its reason joins the `why` of the one
// chosen, so a skipped venv is never silent.
//
// Importable: findInterpreter.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import {
	delimiter,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import { VENV_PYTHONS } from "../runners.mjs";

// The first bytes of an executable binary: ELF, PE (MZ) and the Mach-O forms.
const BINARY_MAGIC = [
	[0x7f, 0x45, 0x4c, 0x46],
	[0x4d, 0x5a],
	[0xfe, 0xed, 0xfa, 0xce],
	[0xfe, 0xed, 0xfa, 0xcf],
	[0xce, 0xfa, 0xed, 0xfe],
	[0xcf, 0xfa, 0xed, 0xfe],
	[0xca, 0xfe, 0xba, 0xbe],
];

/** True when the file at `path` starts like a binary; false when it cannot be read. */
const isBinary = (path) => {
	const head = Buffer.alloc(4);
	try {
		const fd = openSync(path, "r");
		try {
			readSync(fd, head, 0, 4, 0);
		} finally {
			closeSync(fd);
		}
	} catch {
		return false;
	}
	return BINARY_MAGIC.some((magic) =>
		magic.every((byte, i) => head[i] === byte),
	);
};

const isInside = (folder, path) => {
	const rel = relative(folder, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

const realOrNull = (path) => {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
};

const readOrNull = (path) => {
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return null;
	}
};

/** `path` as the reasons show it: from the root with `/` when inside it, else as is. */
const shown = (root, path) =>
	isInside(root, path) ? relative(root, path).split("\\").join("/") : path;

/** The `home` folder a `pyvenv.cfg` text names, or null. */
const homeOf = (cfg) => /^\s*home\s*=\s*(.+?)\s*$/m.exec(cfg)?.[1] ?? null;

/** True when the real path `real` is inside one of `folders` (each resolved first). */
const insideAny = (folders, real) =>
	folders
		.filter(Boolean)
		.map(realOrNull)
		.some((folder) => folder !== null && isInside(folder, real));

/** Why the venv at `dir` must not be trusted as committed, or null (one outside the
    repository is never committed to it). */
const committedWhy = (root, dir) => {
	if (!isInside(root, dir)) return null;
	const name = shown(root, dir);
	const tracked = spawnSync("git", ["ls-files", "-z", "--", name], {
		cwd: root,
		encoding: "utf-8",
	});
	if (tracked.status !== 0) return `cannot tell whether ${name} is committed`;
	return tracked.stdout === ""
		? null
		: `${name} is committed to the repository`;
};

/** Why the python `exe` of the venv at `dir` must not run, or null (see the header). */
const venvDistrust = (root, dir, exe) => {
	const committed = committedWhy(root, dir);
	if (committed !== null) return committed;
	const cfg = readOrNull(join(dir, "pyvenv.cfg"));
	if (cfg === null) return `no pyvenv.cfg in ${shown(root, dir)}`;
	const real = realOrNull(exe);
	if (real === null || !insideAny([dir, homeOf(cfg)], real))
		return `${shown(root, exe)} resolves outside ${shown(root, dir)} and its pyvenv.cfg home`;
	return isBinary(real)
		? null
		: `${shown(root, exe)} is not an interpreter binary`;
};

/** The venv at `dir` as a candidate: `{ python, venv }`, or `{ skip }` with the reason. */
const venvAt = (root, dir) => {
	const exe = VENV_PYTHONS.map((path) => join(dir, path)).find(existsSync);
	if (exe === undefined)
		return { skip: `${shown(root, dir)}: no python in it` };
	const why = venvDistrust(root, dir, exe);
	return why === null ? { python: exe, venv: shown(root, dir) } : { skip: why };
};

/** `folder` and every folder above it up to the root, nearest first, absolute. */
const foldersUp = (root, folder) => {
	const parts = folder ? folder.split("/") : [];
	return parts
		.map((_, i) => join(root, ...parts.slice(0, parts.length - i)))
		.concat(root);
};

// ---- the steps, each a list of candidates: found, skipped, or none ----

const fromVirtualEnv = ({ root, env }) => {
	if (!env.VIRTUAL_ENV) return [];
	const found = venvAt(root, resolve(env.VIRTUAL_ENV));
	return found.skip
		? [{ skip: `VIRTUAL_ENV ${env.VIRTUAL_ENV}: ${found.skip}` }]
		: [{ ...found, how: "VIRTUAL_ENV", why: `VIRTUAL_ENV ${env.VIRTUAL_ENV}` }];
};

const fromFolders = ({ root, folder }) =>
	foldersUp(root, folder).flatMap((dir) =>
		[".venv", "venv"]
			.map((name) => join(dir, name))
			.filter(existsSync)
			.map((path) => {
				const found = venvAt(root, path);
				return found.skip
					? found
					: {
							...found,
							how: "venv",
							why: `${found.venv} nearest the test file`,
						};
			}),
	);

/** The nearest `pyproject.toml` from `folder` up to the root: `{ dir, text }` or null. */
const projectOf = ({ root, folder }) => {
	for (const dir of foldersUp(root, folder)) {
		const text = readOrNull(join(dir, "pyproject.toml"));
		if (text !== null) return { dir, text };
	}
	return null;
};

/** The `name = "…"` of the TOML table `table` in `text`, or null. */
const nameIn = (text, table) => {
	let current = null;
	for (const line of text.split(/\r?\n/)) {
		const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
		if (header) current = header[1].trim();
		const name = /^\s*name\s*=\s*["']([^"']+)["']/.exec(line);
		if (current === table && name) return name[1];
	}
	return null;
};

/** Poetry's cache folder by its configuration docs: macOS, Windows, else Unix. */
const poetryCache = (env) => {
	if (env.POETRY_CACHE_DIR) return env.POETRY_CACHE_DIR;
	if (process.platform === "win32")
		return join(
			env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"),
			"pypoetry/Cache",
		);
	if (process.platform === "darwin")
		return join(homedir(), "Library/Caches/pypoetry");
	return join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "pypoetry");
};

/** The `<name>-<hash>` start Poetry gives a project's venv names: the name made a
    canonical package name, then its unsafe characters replaced, cut at 42; the hash the
    first 8 characters of the URL-safe base64 of the SHA-256 of the project folder. */
const poetryPrefix = (name, dir) => {
	const canonical = name.toLowerCase().replace(/[-_.]+/g, "-");
	const safe = canonical.replace(/[ $`!*@"\\\r\n\t]/g, "_").slice(0, 42);
	const real = realOrNull(dir) ?? dir;
	const folder = process.platform === "win32" ? real.toLowerCase() : real;
	const hash = createHash("sha256").update(folder).digest("base64url");
	return { safe, exact: `${safe}-${hash.slice(0, 8)}-py` };
};

const versionOf = (name) =>
	(/-py(\d+)\.(\d+)$/.exec(name) ?? [0, 0, 0]).slice(1).map(Number);

const newestFirst = (a, b) => {
	const [x, y] = [versionOf(a), versionOf(b)];
	return y[0] - x[0] || y[1] - x[1];
};

/** The venv names of `store` for the project: its exact `<name>-<hash>-py*` ones, else
    every `<name>-<8 characters>-py*` one when they all share one hash. Newest first. */
const poetryNames = (store, { safe, exact }) => {
	let names;
	try {
		names = readdirSync(store);
	} catch {
		return [];
	}
	const own = names.filter((n) => n.startsWith(exact));
	if (own.length) return own.sort(newestFirst);
	const named = names.filter((n) =>
		new RegExp(
			`^${safe.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[\\w-]{8}-py\\d`,
		).test(n),
	);
	const hashes = new Set(named.map((n) => n.slice(0, safe.length + 10)));
	return hashes.size === 1 ? named.sort(newestFirst) : [];
};

const fromPoetry = (ctx) => {
	const project = projectOf(ctx);
	if (project === null || !/^\s*\[tool\.poetry\]/m.test(project.text))
		return [];
	const name =
		nameIn(project.text, "tool.poetry") ?? nameIn(project.text, "project");
	if (name === null) return [];
	const store =
		ctx.env.POETRY_VIRTUALENVS_PATH ??
		join(poetryCache(ctx.env), "virtualenvs");
	return poetryNames(store, poetryPrefix(name, project.dir)).map((venv) => {
		const found = venvAt(ctx.root, join(store, venv));
		return found.skip
			? found
			: { ...found, how: "poetry", why: `Poetry venv ${venv} in ${store}` };
	});
};

const fromUv = (ctx) => {
	const wanted = ctx.env.UV_PROJECT_ENVIRONMENT;
	const project = wanted ? projectOf(ctx) : null;
	if (project === null) return [];
	const found = venvAt(ctx.root, resolve(project.dir, wanted));
	return found.skip
		? [{ skip: `UV_PROJECT_ENVIRONMENT ${wanted}: ${found.skip}` }]
		: [{ ...found, how: "uv", why: `UV_PROJECT_ENVIRONMENT ${wanted}` }];
};

/** Where the program `name` is on PATH, or null (Windows: with a PATHEXT extension). */
const onPath = (env, name) => {
	const folders = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
	const exts =
		process.platform === "win32"
			? (env.PATHEXT ?? ".EXE").split(";").filter(Boolean)
			: [""];
	for (const folder of folders)
		for (const ext of exts) {
			const path = join(folder, `${name}${ext.toLowerCase()}`);
			if (existsSync(path)) return path;
		}
	return null;
};

const PATH_PROGRAMS = [
	["python3", []],
	["python", []],
	["py", ["-3"]],
];

const fromPath = ({ env }) => {
	const found = PATH_PROGRAMS.map(([name, args]) => ({
		name,
		args,
		path: onPath(env, name),
	})).filter((p) => p.path !== null);
	if (found.length === 0) return [{ skip: "no python3, python or py on PATH" }];
	return found.map(({ name, args, path }) => {
		const label = `${[name, ...args].join(" ")} on PATH (${path})`;
		return isBinary(realOrNull(path) ?? path)
			? { python: path, args, venv: null, how: "PATH", why: label }
			: { skip: `${label} is not an interpreter binary` };
	});
};

const STEPS = [fromVirtualEnv, fromFolders, fromPoetry, fromUv, fromPath];

/** The configured interpreter: a venv's when its folder's parent holds a `pyvenv.cfg`. */
const fromConfig = (root, configured) => {
	const exe = resolve(root, configured);
	const dir = dirname(dirname(exe));
	if (!existsSync(exe))
		return { why: `facts.python ${configured} not run: it does not exist` };
	const distrust = existsSync(join(dir, "pyvenv.cfg"))
		? venvDistrust(root, dir, exe)
		: isBinary(realOrNull(exe) ?? exe)
			? null
			: `${configured} is not an interpreter binary`;
	if (distrust !== null)
		return { why: `facts.python ${configured} not run: ${distrust}` };
	return {
		python: exe,
		args: [],
		venv: null,
		how: "config",
		why: "facts.python in .odin/config.json",
	};
};

/** The Python to run for a test in `folder` (from `root`, `/`-separated, `""` the root):
    `{ python (absolute), args, venv (shown, or null), how, why }`, or `{ why }` when
    none is usable. `configured` is the `facts.python` entry, `env` the environment. */
export const findInterpreter = ({
	root,
	folder = "",
	configured,
	env = process.env,
}) => {
	if (configured) return fromConfig(root, configured);
	const skipped = [];
	for (const step of STEPS)
		for (const candidate of step({ root, folder, env })) {
			if (candidate.skip) {
				skipped.push(candidate.skip);
				continue;
			}
			const why = skipped.length
				? `${candidate.why} (skipped: ${skipped.join("; ")})`
				: candidate.why;
			return { args: [], venv: null, ...candidate, why };
		}
	return { why: `no Python interpreter: ${skipped.join("; ")}` };
};
