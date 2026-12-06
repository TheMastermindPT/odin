// runners.mjs — the one owner of runner selection for a re-proof call: for the test files
// it runs, which runner runs them, from which folder (the runner root), and the runner
// tail of the call's line (`[--in <folder>] [--link <folder>]... [--env <name>=<value>]...
// -- <runner> ...`, with `{report}` and `{tests}` for reprove-red.mjs to fill in).
// slice-preflight.mjs prints the tail after each re-proof line; detectRunners lists what
// a repository holds, with the evidence, for a report.
//
// A test file belongs to Playwright when the nearest `playwright.config.{ts,js,mjs,cjs,
// mts,cts}` above it (up to the repository root) covers it: the file is inside the
// config's `testDir` when that is one plain string, else inside the config's folder.
// When vitest could also run the file and the config gives no plain `testDir` string
// (none, or one built in code), the file is ambiguous: no runner is guessed and the
// reason is returned as `{ ambiguous }`. Playwright runs from the config's folder with
// its JSON report written to `{report}` (PLAYWRIGHT_JSON_OUTPUT_FILE), since its JUnit
// report leaves out a spec that fails to load.
//
// Any other test: pytest from `.venv`, or vitest from `node_modules`. The runner runs from
// the nearest folder above the tests holding a project manifest (`package.json`;
// `pyproject.toml`, `setup.cfg`, `setup.py`, `pytest.ini`, `tox.ini`), else the repository
// root. Every runner is found in its folder or the nearest folder above it; a folder other
// than the root adds `--in <folder>`, and the links and the runner are then written from
// it.
//
// A `.odin/config.json` "runners" entry (odin-config.mjs) comes first: the first entry
// whose glob matches a test names its runner and the folder it runs from, whatever
// detection would say; a test it matches outside that folder is an OdinConfigError.
//
// Importable: runnerTail, detectRunners, readTestDir, runnerAt, isPythonManifest.

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { matchesGlob, OdinConfigError } from "./odin-config.mjs";

const isPython = (path) => path.toLowerCase().endsWith(".py");

// The runners a re-proof line can name: the executables (the first found wins), the
// folder to link, the variables to set and the arguments.
const RUNNERS = {
	pytest: {
		exes: [".venv/Scripts/python.exe", ".venv/bin/python"],
		link: ".venv",
		args: ["-m", "pytest", "--junitxml={report}", "{tests}"],
		missing: "no .venv/Scripts/python.exe or .venv/bin/python",
	},
	vitest: {
		exes: ["node_modules/vitest/vitest.mjs"],
		link: "node_modules",
		args: ["run", "--reporter=junit", "--outputFile={report}", "{tests}"],
		missing: "no node_modules/vitest/vitest.mjs",
		node: true,
	},
	playwright: {
		exes: [
			"node_modules/@playwright/test/cli.js",
			"node_modules/playwright/cli.js",
		],
		link: "node_modules",
		env: ["PLAYWRIGHT_JSON_OUTPUT_FILE={report}"],
		args: ["test", "--reporter=json", "{tests}"],
		missing:
			"no node_modules/@playwright/test/cli.js or node_modules/playwright/cli.js",
		node: true,
	},
};

// The files that mark a project folder, by runner: the folder it runs from.
const MANIFESTS = {
	pytest: ["pyproject.toml", "setup.cfg", "setup.py", "pytest.ini", "tox.ini"],
	vitest: ["package.json"],
};

const PLAYWRIGHT_CONFIGS = ["ts", "js", "mjs", "cjs", "mts", "cts"].map(
	(ext) => `playwright.config.${ext}`,
);

const parentOf = (path) => path.split("/").slice(0, -1).join("/");

/** `folder` and every folder above it up to the root, nearest first (`""` is the root). */
const chainFrom = (folder) => {
	const parts = folder ? folder.split("/") : [];
	return parts
		.map((_, i) => parts.slice(0, parts.length - i).join("/"))
		.concat("");
};

/** The folders from the common folder of `paths` up to the repository root, nearest
    first, as `/` paths from the root (`""` is the root). */
const foldersUp = (paths) => {
	const dirs = paths.map((path) => path.split("/").slice(0, -1));
	const common = dirs.reduce((a, b) => {
		let i = 0;
		while (i < a.length && a[i] === b[i]) i++;
		return a.slice(0, i);
	});
	return chainFrom(common.join("/"));
};

const under = (folder, path) => (folder ? `${folder}/${path}` : path);

/** `path` (from the root) as written from `folder`, with `/`. */
const fromFolder = (folder, path) => posix.relative(`/${folder}`, `/${path}`);

const inside = (folder, path) => !folder || path.startsWith(`${folder}/`);

/** The runner `runner` run from `chain[0]`, found there or in the nearest folder of
    `chain` above it: `{ folder, exe, home, links }` (paths from the root; `home` is the
    folder the executable was found in, `.venv` or `node_modules`), or `{ folder }`. */
const placeOn = (root, chain, runner) => {
	for (const dir of chain) {
		const exe = runner.exes.find((path) =>
			existsSync(join(root, under(dir, path))),
		);
		if (exe === undefined) continue;
		const home = under(dir, runner.link);
		const own = under(chain[0], runner.link);
		const links = new Set([home]);
		if (dir !== chain[0] && existsSync(join(root, own))) links.add(own);
		return {
			folder: chain[0],
			exe: under(dir, exe),
			home,
			links: [...links].reverse(),
		};
	}
	return { folder: chain[0] };
};

/** Why `runner`, run from `folder`, has no executable. */
const missingWhy = (runner, folder) => {
	const where = folder
		? `in ${folder} or a folder above it`
		: "at the repository root";
	return `${runner.missing} ${where}`;
};

/** The runner `name` run from `folder` (from the root, `""` for the root), found there or
    in the nearest folder above it: `{ exe, home }` (paths from the root; `home` is its
    `.venv` or `node_modules`), or `{ why }` when none is installed. */
export const runnerAt = (root, folder, name) => {
	const runner = RUNNERS[name];
	const { exe, home } = placeOn(root, chainFrom(folder), runner);
	return exe === undefined
		? { why: missingWhy(runner, folder) }
		: { exe, home };
};

/** True for a Python project manifest: a folder holding one is where pytest runs from. */
export const isPythonManifest = (path) =>
	MANIFESTS.pytest.includes(baseName(path));

/** Where `runner` (vitest or pytest) for tests at `paths` runs: from the nearest folder
    holding one of its project manifests, else the root (placeOn). */
const manifestPlace = (root, paths, name) => {
	const up = foldersUp(paths);
	const at = up.findIndex((dir) =>
		MANIFESTS[name].some((file) => existsSync(join(root, under(dir, file)))),
	);
	return placeOn(root, at < 0 ? [""] : up.slice(at), RUNNERS[name]);
};

/** The tail for `runner` placed at `place`, or the reason it cannot be named. */
const tailOf = (runner, { folder, exe, links }) => {
	if (exe === undefined) return { why: missingWhy(runner, folder) };
	const command = fromFolder(folder, exe);
	return {
		tail: [
			...(folder ? ["--in", folder] : []),
			...links.flatMap((link) => ["--link", fromFolder(folder, link)]),
			...(runner.env ?? []).flatMap((pair) => ["--env", pair]),
			"--",
			...(runner.node ? ["node", command] : [command]),
			...runner.args,
		],
	};
};

// ---- Playwright configs, read without running them ----

/** `source` with its comments blanked and its string literals kept, so a `testDir` in a
    comment never counts and a `//` inside a string (a URL) is never a comment. */
const withoutComments = (source) => {
	const pattern =
		/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)/g;
	return source.replace(pattern, (whole, comment) => (comment ? " " : whole));
};

const TEST_DIR_LITERAL =
	/\btestDir\s*:\s*(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\$])*)`)/g;

/** What a Playwright config's source says about `testDir`: `{ kind: "literal", value }`
    for one plain string (the same string when written more than once), `{ kind: "absent" }`
    when the name never appears, else `{ kind: "dynamic" }` (built in code, a variable,
    or several different values). */
export const readTestDir = (source) => {
	const code = withoutComments(source);
	const mentions = code.match(/\btestDir\b/g)?.length ?? 0;
	if (mentions === 0) return { kind: "absent" };
	const values = [...code.matchAll(TEST_DIR_LITERAL)].map(
		(m) => m[1] ?? m[2] ?? m[3],
	);
	const distinct = new Set(values);
	if (values.length !== mentions || distinct.size !== 1)
		return { kind: "dynamic" };
	return { kind: "literal", value: values[0] };
};

/** The nearest Playwright config above the test at `path`, or undefined: `{ config, dir,
    testDir, covers }`, where `testDir` is the folder it claims (from the root; undefined
    for a literal that leaves the repository or is absolute) and `covers` whether it
    claims `path`. */
const playwrightConfigOf = (root, path) => {
	for (const dir of chainFrom(parentOf(path))) {
		const name = PLAYWRIGHT_CONFIGS.find((file) =>
			existsSync(join(root, under(dir, file))),
		);
		if (name === undefined) continue;
		const config = under(dir, name);
		const read = readTestDir(readFileSync(join(root, config), "utf-8"));
		const testDir = claimedFolder(dir, read);
		return {
			config,
			dir,
			read,
			testDir,
			covers: testDir !== undefined && inside(testDir, path),
		};
	}
	return undefined;
};

/** The folder (from the root) a config in `dir` claims, by what its `testDir` reads. */
const claimedFolder = (dir, read) => {
	if (read.kind !== "literal") return dir;
	if (posix.isAbsolute(read.value) || /^[A-Za-z]:/.test(read.value))
		return undefined;
	const folder = posix.normalize(posix.join(dir || ".", read.value));
	if (folder === ".." || folder.startsWith("../")) return undefined;
	return folder === "." ? "" : folder.replace(/\/$/, "");
};

// ---- choosing the runner of one call ----

/** The claim of the first config entry matching `path`, or undefined: `{ runner,
    folder, fixed: true }`. */
const entryClaim = (config, path) => {
	const i = config.runners.findIndex((entry) => matchesGlob(entry.match, path));
	if (i < 0) return undefined;
	const { runner, root: folder } = config.runners[i];
	if (!inside(folder, path))
		throw new OdinConfigError(
			`runners[${i}] matches ${path}, which is outside its root ${folder || "."}`,
		);
	return { runner, folder, fixed: true };
};

/** Which runner claims the test at `path`: a config entry's, `{ runner: "playwright",
    folder }`, the language default `{ runner: "pytest" | "vitest" }` (placed by its
    manifests), or `{ ambiguous }` with the reason. */
const claimOf = (root, path, config) => {
	const named = entryClaim(config, path);
	if (named) return named;
	const fallback = { runner: isPython(path) ? "pytest" : "vitest" };
	if (isPython(path)) return fallback;
	const pw = playwrightConfigOf(root, path);
	if (!pw?.covers) return fallback;
	const playwright = { runner: "playwright", folder: pw.dir };
	if (pw.read.kind === "literal") return playwright;
	if (manifestPlace(root, [path], "vitest").exe === undefined)
		return playwright;
	const why =
		pw.read.kind === "absent"
			? "gives no testDir"
			: "builds its testDir in code";
	return {
		ambiguous: `${path}: ${pw.config} ${why}, and vitest can also run it`,
	};
};

const labelOf = ({ runner, folder, fixed }) =>
	fixed || runner === "playwright" ? `${runner} (${folder || "."})` : runner;

const NO_CONFIG = { runners: [] };

/** The runner tail of a re-proof line for tests at `paths` (from the repository root
    `root`), as words: `{ tail }`, `{ why }` when none can be named, or `{ ambiguous }`
    when the runner of a test cannot be told; `config` is the checked
    `.odin/config.json` (loadOdinConfig). A project in a subfolder runs from it
    (`--in <folder>`), so its report paths match (issue draft 20261124-123428-d6faf9de). */
export const runnerTail = (root, paths, { config = NO_CONFIG } = {}) => {
	const claims = paths.map((path) => claimOf(root, path, config));
	const unsure = claims.find((claim) => claim.ambiguous);
	if (unsure) return { ambiguous: unsure.ambiguous };
	const labels = [...new Set(claims.map(labelOf))];
	if (claims.some((claim) => claim.folder !== undefined)) {
		if (labels.length > 1)
			return { why: `tests for more than one runner: ${labels.join(", ")}` };
		const runner = RUNNERS[claims[0].runner];
		return tailOf(runner, placeOn(root, chainFrom(claims[0].folder), runner));
	}
	if (labels.length > 1) return { why: "tests in Python and another language" };
	const [name] = labels;
	return tailOf(RUNNERS[name], manifestPlace(root, paths, name));
};

// ---- what a repository holds (odin doctor) ----

const baseName = (path) => path.split("/").at(-1);

/** The Playwright runner of the config at `config`, with its evidence. */
const playwrightEntry = (root, config) => {
	const dir = parentOf(config);
	const read = readTestDir(readFileSync(join(root, config), "utf-8"));
	const testDir = claimedFolder(dir, read);
	const claim = {
		literal: `testDir ${testDir ?? `${read.value} (outside the repository)`}`,
		absent: "no testDir: the config's folder",
		dynamic: "testDir built in code: the config's folder",
	}[read.kind];
	return entryOf("playwright", dir, [config, claim], root);
};

/** One detected runner: `{ runner, root, evidence }`, the evidence ending in the
    executable found or the reason none was. */
const entryOf = (name, folder, evidence, root) => {
	const runner = RUNNERS[name];
	const { exe } = placeOn(root, chainFrom(folder), runner);
	return {
		runner: name,
		root: folder,
		evidence: [...evidence, exe ?? runner.missing],
	};
};

/** The runners the repository at `root` holds, from its file list `files` (paths from
    the root, `/`): each Playwright config, and each folder holding a project manifest
    (package.json: vitest, when vitest is installed; a Python manifest: pytest), as
    `{ runner, root, evidence }`, sorted by root then runner, after each
    `.odin/config.json` "runners" entry of `config`. A manifest folder whose runner is not
    installed is left out; a Playwright config or a config entry never is. */
export const detectRunners = (root, files, { config = NO_CONFIG } = {}) => {
	const named = config.runners.map(({ match, runner, root: folder }, i) =>
		entryOf(
			runner,
			folder,
			[`.odin/config.json runners[${i}]: ${match}`],
			root,
		),
	);
	const found = files
		.filter((path) => PLAYWRIGHT_CONFIGS.includes(baseName(path)))
		.map((config) => playwrightEntry(root, config));
	for (const name of ["vitest", "pytest"]) {
		const folders = new Set(
			files
				.filter((path) => MANIFESTS[name].includes(baseName(path)))
				.map(parentOf),
		);
		for (const folder of folders) {
			const manifest = MANIFESTS[name].find((file) =>
				files.includes(under(folder, file)),
			);
			const entry = entryOf(name, folder, [under(folder, manifest)], root);
			if (entry.evidence.at(-1) !== RUNNERS[name].missing) found.push(entry);
		}
	}
	const sorted = found.sort(
		(a, b) => a.root.localeCompare(b.root) || a.runner.localeCompare(b.runner),
	);
	return [...named, ...sorted];
};
