// runners.mjs — the one owner of runner selection for a re-proof call: for the test files
// it runs, which runner runs them, from which folder (the runner root), and the runner
// tail of the call's line (`[--in <folder>] [--link <folder>]... [--env <name>=<value>]...
// -- <runner> ...`, with `{report}` and `{tests}` for reprove-red.mjs to fill in).
// slice-preflight.mjs prints the tail after each re-proof line; detectRunners lists what
// a repository holds, with the evidence, for a report.
//
// A test file belongs to Playwright when a Playwright config (playwright-configs.mjs: one
// named `playwright*.config.*`, or a `*.config.*` importing Playwright) in the nearest
// folder above it holding any (up to the repository root) covers it: the file is inside
// the config's `testDir` when that is one plain string, else inside the config's folder.
// Of several covering it, the one claiming the deepest folder wins; two equally deep are
// ambiguous (odin#68). When vitest could also run the file and the config gives no plain
// `testDir` string (none, or one built in code), the file is ambiguous: no runner is
// guessed and the reason is returned as `{ ambiguous }`. Playwright runs from the
// config's folder with its JSON report written to `{report}` (PLAYWRIGHT_JSON_OUTPUT_FILE),
// since its JUnit report leaves out a spec that fails to load; a config not named
// `playwright.config.*` is passed with `--config <name>`, and tests of two configs never
// share a call.
//
// A file that is neither Python nor JavaScript/TypeScript (a Go test, a YAML file) has no
// runner here: the caller is told so, and names it by hand.
//
// Any other test: pytest from `.venv`, or vitest from `node_modules`, or Jest from
// `node_modules` when the test's project folder (its nearest package.json) shows Jest (a
// `jest.config.*` file there, or a jest dependency) and no vitest is installed for it;
// with vitest installed too the test is ambiguous, as above. Jest writes its `--json`
// report to `{report}` (jest-report.mjs reads it). The runner runs from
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
// Importable: runnerTail, runnerFor, detectRunners, uninstalledRunners, readTestDir,
// runnerAt, isPythonManifest, isJs, VENV_PYTHONS.

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { matchesGlob, OdinConfigError } from "./odin-config.mjs";
import {
	configsIn,
	isDefaultName,
	isPlaywrightConfig,
	withoutComments,
} from "./playwright-configs.mjs";
import { extOf, JS_CODE_EXTS } from "./source-vocab.mjs";

const isPython = (path) => path.toLowerCase().endsWith(".py");

/** True for a file Vitest, Jest or Playwright can run. */
export const isJs = (path) => JS_CODE_EXTS.includes(extOf(path));

/** Where a venv keeps its python, from the venv's folder: Windows, then POSIX. */
export const VENV_PYTHONS = ["Scripts/python.exe", "bin/python"];

// The runners a re-proof line can name: the executables (the first found wins), the
// folder to link, the variables to set and the arguments.
const RUNNERS = {
	pytest: {
		exes: VENV_PYTHONS.map((exe) => `.venv/${exe}`),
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
	// Jest's CLI docs: `--json` prints the results as JSON, `--outputFile` writes them to
	// a file instead, `--runTestsByPath` takes the files as exact paths, not patterns.
	jest: {
		exes: ["node_modules/jest/bin/jest.js"],
		link: "node_modules",
		args: ["--json", "--outputFile={report}", "--runTestsByPath", "{tests}"],
		missing: "no node_modules/jest/bin/jest.js",
		node: true,
	},
};

// The files that mark a project folder, by runner: the folder it runs from.
const MANIFESTS = {
	pytest: ["pyproject.toml", "setup.cfg", "setup.py", "pytest.ini", "tox.ini"],
	vitest: ["package.json"],
	jest: ["package.json"],
};

// Jest's config files (its Configuration docs).
const JEST_CONFIGS = ["js", "ts", "mjs", "cjs", "mts", "cts", "json"].map(
	(ext) => `jest.config.${ext}`,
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

/** The runner's arguments, with `--config <config>` after its first (Playwright's
    `test`) when a config of another name is given. */
const argsOf = (runner, config) =>
	config === undefined
		? runner.args
		: [runner.args[0], "--config", config, ...runner.args.slice(1)];

/** The tail for `runner` placed at `place`, or the reason it cannot be named. */
const tailOf = (runner, { folder, exe, links }, config) => {
	if (exe === undefined) return { why: missingWhy(runner, folder) };
	const command = fromFolder(folder, exe);
	return {
		tail: [
			...(folder ? ["--in", folder] : []),
			...links.flatMap((link) => ["--link", fromFolder(folder, link)]),
			...(runner.env ?? []).flatMap((pair) => ["--env", pair]),
			"--",
			...(runner.node ? ["node", command] : [command]),
			...argsOf(runner, config),
		],
	};
};

// ---- Playwright configs, read without running them ----

const TEST_DIR_LITERAL =
	/\btestDir\s*:\s*(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\$])*)`)/g;

// A string literal, or one bracket or comma, of comment-free config code.
const ARRAY_TOKEN =
	/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[[\]{}(),]/g;
const OPENERS = new Set(["[", "{", "("]);
const CLOSERS = new Set(["]", "}", ")"]);

/** The array whose `[` is at `open` in `code`: `{ elements, end }`, its elements' source
    texts and the index just past its `]`; undefined when it never closes. Brackets and
    commas inside strings never count. */
const arrayAt = (code, open) => {
	const elements = [];
	let start = open + 1;
	for (const mark of ownMarks(code, open)) {
		elements.push(code.slice(start, mark.index).trim());
		if (mark[0] !== ",")
			return { elements: elements.filter(Boolean), end: mark.index + 1 };
		start = mark.index + 1;
	}
	return undefined;
};

/** The commas and closing brackets at the own depth of the array whose `[` is at
    `open` in `code`, in order (regex matches, so each has its `index`). */
function* ownMarks(code, open) {
	let depth = 0;
	const tokens = new RegExp(ARRAY_TOKEN.source, "g");
	tokens.lastIndex = open + 1;
	for (let m = tokens.exec(code); m; m = tokens.exec(code)) {
		const token = m[0];
		if (OPENERS.has(token)) depth++;
		else if (depth > 0) depth -= CLOSERS.has(token) ? 1 : 0;
		else if (token === "," || CLOSERS.has(token)) yield m;
	}
}

/** Whether `values` (the literal testDirs) are one string written at every one of the
    `mentions`. */
const oneLiteral = (values, mentions) =>
	values.length === mentions && new Set(values).size === 1;

const MENTIONS_TEST_DIR = /\btestDir\b/;

/** Whether a config's `projects: [...]` (in comment-free `code`) has projects that run
    from different folders, which a literal count cannot see (S2-3): with no top-level
    testDir, one project giving its own and another giving none (that one runs from the
    config's folder); or a project that is not an object literal, so it cannot be read.
    Projects giving different literals are readTestDir's distinct values. */
const projectsSplit = (code) => {
	const at = /\bprojects\s*:\s*\[/.exec(code);
	if (at === null) return false;
	const array = arrayAt(code, at.index + at[0].length - 1);
	if (array === undefined) return true;
	if (array.elements.some((project) => !project.startsWith("{"))) return true;
	const own = array.elements.map((project) => MENTIONS_TEST_DIR.test(project));
	const outside = code.slice(0, at.index) + code.slice(array.end);
	if (MENTIONS_TEST_DIR.test(outside)) return false;
	return own.includes(true) && own.includes(false);
};

/** What a Playwright config's source says about `testDir`: `{ kind: "literal", value }`
    for one plain string (the same string when written more than once), `{ kind: "absent" }`
    when the name never appears, else `{ kind: "dynamic" }` (built in code, a variable,
    several different values, or projects that run from different folders). */
export const readTestDir = (source) => {
	const code = withoutComments(source);
	const mentions = code.match(/\btestDir\b/g)?.length ?? 0;
	if (mentions === 0) return { kind: "absent" };
	const values = [...code.matchAll(TEST_DIR_LITERAL)].map(
		(m) => m[1] ?? m[2] ?? m[3],
	);
	if (!oneLiteral(values, mentions) || projectsSplit(code))
		return { kind: "dynamic" };
	return { kind: "literal", value: values[0] };
};

/** The config `name` in `dir`, read: `{ config, name, dir, read, testDir }`, where
    `testDir` is the folder it claims (from the root; undefined for a literal that leaves
    the repository or is absolute). */
const readConfig = (root, dir, name) => {
	const config = under(dir, name);
	const read = readTestDir(readFileSync(join(root, config), "utf-8"));
	return { config, name, dir, read, testDir: claimedFolder(dir, read) };
};

const depth = (folder) => (folder ? folder.split("/").length : 0);

/** The Playwright config claiming the test at `path`, from the nearest folder above it
    holding any (playwright-configs.mjs): of those whose claimed folder holds the test,
    the one claiming the deepest folder; `{ ambiguous }` when two claim it equally deep;
    undefined when none does. */
const playwrightConfigOf = (root, path) => {
	const dir = chainFrom(parentOf(path)).find(
		(folder) => configsIn(root, folder).length > 0,
	);
	if (dir === undefined) return undefined;
	const covering = configsIn(root, dir)
		.map((name) => readConfig(root, dir, name))
		.filter((c) => c.testDir !== undefined && inside(c.testDir, path));
	const deepest = Math.max(...covering.map((c) => depth(c.testDir)));
	const best = covering.filter((c) => depth(c.testDir) === deepest);
	if (best.length > 1)
		return {
			ambiguous: `${path}: ${best.map((c) => c.config).join(" and ")} both claim it`,
			fix: "two Playwright configs claim this file: pass the one you mean",
		};
	return best[0];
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

// ---- Jest projects, read without running anything ----

/** True when the package.json at `file` lists `name` as a dependency; false when it
    cannot be read or parsed (odin doctor reports such a file on its own line). */
const dependsOn = (file, name) => {
	try {
		const pkg = JSON.parse(readFileSync(file, "utf-8"));
		return [pkg?.dependencies, pkg?.devDependencies].some(
			(deps) => deps && typeof deps === "object" && Object.hasOwn(deps, name),
		);
	} catch {
		return false;
	}
};

/** What shows the folder `folder` (from the root) is a Jest project: its
    `jest.config.*`, or `<folder>/package.json depends on jest`; undefined when nothing
    does. */
const jestEvidence = (root, folder) => {
	const config = JEST_CONFIGS.map((name) => under(folder, name)).find((path) =>
		existsSync(join(root, path)),
	);
	if (config !== undefined) return config;
	const manifest = under(folder, "package.json");
	return dependsOn(join(root, manifest), "jest")
		? `${manifest} depends on jest`
		: undefined;
};

/** The JavaScript default for the test at `path` with no Playwright config claiming
    it: Jest when its project folder (the nearest package.json) shows Jest and no vitest
    is installed for it, `{ ambiguous }` when both are, else vitest. */
const jsDefault = (root, path) => {
	const vitest = { runner: "vitest" };
	const { folder } = manifestPlace(root, [path], "jest");
	const shown = jestEvidence(root, folder);
	if (shown === undefined) return vitest;
	if (manifestPlace(root, [path], "vitest").exe === undefined)
		return { runner: "jest" };
	return { ambiguous: `${path}: ${shown}, and vitest can also run it` };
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

/** The claim of a test outside JavaScript: pytest, or none; undefined for one in it. */
const otherClaim = (path) => {
	if (isPython(path)) return { runner: "pytest" };
	return isJs(path) ? undefined : { none: `no runner is known for ${path}` };
};

/** Which runner claims the test at `path`: a config entry's, `{ runner: "playwright",
    folder, config? }` (`config` the config's name when it is not the default one), the
    language default `{ runner: "pytest" | "vitest" | "jest" }` (placed by its manifests,
    jsDefault), `{ ambiguous }` with the reason, or `{ none }`, the reason no runner here
    can run it (a Go test, a YAML file). */
const claimOf = (root, path, config) => {
	const named = entryClaim(config, path) ?? otherClaim(path);
	if (named) return named;
	const pw = playwrightConfigOf(root, path);
	if (pw === undefined) return jsDefault(root, path);
	if (pw.ambiguous) return pw;
	const playwright = {
		runner: "playwright",
		folder: pw.dir,
		...(isDefaultName(pw.name) ? {} : { config: pw.name }),
	};
	if (pw.read.kind === "literal") return playwright;
	const unit = unitRunnerOf(root, path);
	if (unit === undefined) return playwright;
	const why =
		pw.read.kind === "absent"
			? "gives no testDir"
			: "builds its testDir in code";
	return {
		ambiguous: `${path}: ${pw.config} ${why}, and ${unit} can also run it`,
	};
};

/** The first unit runner (vitest, then jest) that could also run the test at `path`:
    vitest installed for it, or its project folder showing Jest; undefined when none. */
const unitRunnerOf = (root, path) => {
	if (manifestPlace(root, [path], "vitest").exe !== undefined) return "vitest";
	const { folder } = manifestPlace(root, [path], "jest");
	return jestEvidence(root, folder) === undefined ? undefined : "jest";
};

const labelOf = ({ runner, folder, fixed, config }) => {
	if (!fixed && runner !== "playwright") return runner;
	const where = [folder || ".", config].filter(Boolean).join(", ");
	return `${runner} (${where})`;
};

const NO_CONFIG = { runners: [] };

/** The runner tail of a re-proof line for tests at `paths` (from the repository root
    `root`), as words: `{ tail }`, `{ why }` when none can be named, or `{ ambiguous,
    fix? }` when the runner of a test cannot be told (`fix` the advice when this kind of
    ambiguity has its own: two configs claiming it equally deep); `config` is the checked
    `.odin/config.json` (loadOdinConfig). A project in a subfolder runs from it
    (`--in <folder>`), so its report paths match (issue draft 20261124-123428-d6faf9de). */
export const runnerTail = (root, paths, { config = NO_CONFIG } = {}) => {
	const claims = paths.map((path) => claimOf(root, path, config));
	const unsure = claims.find((claim) => claim.ambiguous);
	if (unsure)
		return {
			ambiguous: unsure.ambiguous,
			...(unsure.fix ? { fix: unsure.fix } : {}),
		};
	const unknown = claims.find((claim) => claim.none);
	if (unknown) return { why: unknown.none };
	const labels = [...new Set(claims.map(labelOf))];
	if (claims.some((claim) => claim.folder !== undefined)) {
		if (labels.length > 1)
			return { why: `tests for more than one runner: ${labels.join(", ")}` };
		const runner = RUNNERS[claims[0].runner];
		return tailOf(
			runner,
			placeOn(root, chainFrom(claims[0].folder), runner),
			claims[0].config,
		);
	}
	if (labels.length > 1)
		return {
			why: labels.includes("pytest")
				? "tests in Python and another language"
				: `tests for more than one runner: ${labels.join(", ")}`,
		};
	const [name] = labels;
	return tailOf(RUNNERS[name], manifestPlace(root, paths, name));
};

/** Which runner runs the one test file at `path` and from which folder (from the root,
    `""` for the root), chosen as runnerTail chooses: `{ runner, folder }`, or
    `{ ambiguous }`, with `config`, the Playwright config's name, when it is not the
    default one. For a plain command line, so no executable need be installed. */
export const runnerFor = (root, path, { config = NO_CONFIG } = {}) => {
	const claim = claimOf(root, path, config);
	const untold = claim.ambiguous ?? claim.none;
	if (untold) return { ambiguous: untold };
	const folder =
		claim.folder ?? manifestPlace(root, [path], claim.runner).folder;
	return {
		runner: claim.runner,
		folder,
		...(claim.config ? { config: claim.config } : {}),
	};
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

/** The Jest runner of each folder in `files` holding a package.json that shows Jest
    (jestEvidence) with Jest installed for it. */
const jestEntries = (root, files) =>
	files
		.filter((path) => baseName(path) === "package.json")
		.map(parentOf)
		.flatMap((folder) => {
			const shown = jestEvidence(root, folder);
			if (shown === undefined) return [];
			const entry = entryOf("jest", folder, [shown], root);
			return entry.evidence.at(-1) === RUNNERS.jest.missing ? [] : [entry];
		});

const PYTHON_DEPS = /^(?:[\w.-]*requirements[\w.-]*\.txt|pyproject\.toml)$/;
// `pytest` at the start of a line or of a quoted text, a plugin (`pytest-cov`) left out.
const NAMES_PYTEST = /(?:^[ \t]*|["'])pytest(?=\s*(?:$|["'=<>~!;[,@]))/m;

/** True when the Python dependency file at `file` names pytest outside a comment; false
    when it cannot be read. */
const namesPytest = (file) => {
	try {
		return NAMES_PYTEST.test(
			readFileSync(file, "utf-8").replace(/(^|\s)#.*/g, "$1"),
		);
	} catch {
		return false;
	}
};

/** The runners the dependency file at `path` (from the root) names. */
const runnersNamedIn = (root, path) => {
	const file = join(root, path);
	if (baseName(path) === "package.json")
		return ["vitest", "jest"].filter((name) => dependsOn(file, name));
	return PYTHON_DEPS.test(baseName(path)) && namesPytest(file)
		? ["pytest"]
		: [];
};

/** The runners a dependency file in `files` names that are not installed for its folder,
    as before the first install: `{ runner, manifest, why }`, once for each folder. */
export const uninstalledRunners = (root, files) => {
	const missing = new Map();
	for (const manifest of files)
		for (const runner of runnersNamedIn(root, manifest)) {
			const folder = parentOf(manifest);
			const { why } = runnerAt(root, folder, runner);
			const key = `${runner} ${folder}`;
			if (why !== undefined && !missing.has(key))
				missing.set(key, { runner, manifest, why });
		}
	return [...missing.values()];
};

/** The runners the repository at `root` holds, from its file list `files` (paths from
    the root, `/`): each Playwright config, and each folder holding a project manifest
    (package.json: vitest, when vitest is installed, and jest, when it shows Jest and
    Jest is installed; a Python manifest: pytest), as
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
		.filter((path) => isPlaywrightConfig(root, path))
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
	found.push(...jestEntries(root, files));
	const sorted = found.sort(
		(a, b) => a.root.localeCompare(b.root) || a.runner.localeCompare(b.runner),
	);
	return [...named, ...sorted];
};
