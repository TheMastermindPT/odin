// doctor-pytest.ts: `odin doctor`'s note on a pytest suite that can only use one core. It is
// information: never a check, so it never changes the verdict or the exit code.
//
// pytest runs its tests one after another unless pytest-xdist is installed and `-n` (or
// `--numprocesses`) asks it for more processes; `-n 0` and `-n 1` ask for one (its docs,
// 2026-12-24, through Context7). `-n` counts from `suite.command`, from PYTEST_ADDOPTS and
// from `addopts` in the pytest config at the root. Whether pytest-xdist is there is read
// from the site-packages of the venv the command runs from. When that venv is not known
// (a bare `pytest` from PATH, no `.venv`), the note never says that it is missing.
// Nothing is run.
//
// The note stays silent unless it is sure: when the words do not show how pytest is
// started (pytest-call.ts), and when an option (UNSURE) or a pytest config beside the
// tests the command names may decide it otherwise.
//
// Importable: pytestNote.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { venvSitePackages } from "../skills/_shared/import-guard.mjs";
import { CONFIG_PATH } from "../skills/_shared/odin-config.mjs";
import { VENV_PYTHONS } from "../skills/_shared/runners.mjs";
import type { ConfigRead } from "./doctor-checks.ts";
import { textOf } from "./project-text.ts";
import { type PytestCall, pytestCallOf } from "./pytest-call.ts";

// `-n 4`, `-n4`, `-qn 4`, `--numprocesses 4`, `--numprocesses=4`: the value, `""` when it
// is the next word.
const PROCESSES = /^(?:-[qsvxl]*n|--numprocesses(?:=|$))(.*)$/;

/** How many processes one `-n` in `words` asks for, and the words it takes up. */
type Asked = {
	readonly at: number;
	readonly length: number;
	readonly value: string;
};

const askedIn = (words: readonly string[]): Asked[] =>
	words.flatMap((word, at) => {
		const found = PROCESSES.exec(word);
		if (found === null) return [];
		return found[1]
			? [{ at, length: 1, value: found[1] }]
			: [{ at, length: 2, value: words[at + 1] ?? "" }];
	});

/** What `words` ask for: nothing, one process, or more; the last `-n` counts. */
const processesOf = (words: readonly string[]): "unset" | "one" | "more" => {
	if (words.some((word) => /^--tx(?:=|$)/.test(word))) return "more";
	const last = askedIn(words).at(-1);
	if (last === undefined) return "unset";
	return /^[01]$/.test(last.value) ? "one" : "more";
};

const CONFIGS = [
	"pytest.toml",
	".pytest.toml",
	"pytest.ini",
	".pytest.ini",
	"pyproject.toml",
	"tox.ini",
	"setup.cfg",
];
// The value of `addopts`: a TOML list or long text, else its line and the indented ones.
const ADDOPTS =
	/^[ \t]*addopts[ \t]*=[ \t]*(\[[^\]]*\]|"""[\s\S]*?"""|'''[\s\S]*?'''|.*(?:\r?\n[ \t]+.*)*)/m;

const optionWords = (text: string): string[] =>
	text.split(/[\s,"'[\]]+/).filter(Boolean);

/** The words of `addopts` in the first pytest config at `root` that sets it. */
const addopts = (root: string): string[] => {
	for (const file of CONFIGS) {
		const text = (textOf({ root }, file) ?? "").replace(/(^|\s)#.*/gm, "$1");
		const found = ADDOPTS.exec(text);
		if (found) return optionWords(found[1] ?? "");
	}
	return [];
};

/** The configured suite of the repository at `root`: its words, and how they start
    pytest. */
type Suite = PytestCall & {
	readonly root: string;
	readonly words: readonly string[];
};

/** The venv a suite runs from: its folder as shown and its Python, from the root. */
type Venv = { readonly folder: string; readonly python: string };

/** The first venv of the suite's `venvs` that is there. */
const venvOf = ({ root, venvs }: Suite): Venv | null => {
	for (const folder of venvs) {
		const python = VENV_PYTHONS.find((path) =>
			existsSync(resolve(root, folder, path)),
		);
		if (python !== undefined) return { folder, python: `${folder}/${python}` };
	}
	return null;
};

/** True for a venv that also reads the packages of the Python it was made from. */
const seesOutside = (venv: string): boolean => {
	try {
		const text = readFileSync(join(venv, "pyvenv.cfg"), "utf-8");
		return /^\s*include-system-site-packages\s*=\s*true/im.test(text);
	} catch {
		return false;
	}
};

/** Whether pytest-xdist is there for the suite, or null when nobody can tell. */
const hasXdist = (
	{ root, words, sure }: Suite,
	venv: Venv | null,
): boolean | null => {
	if (words.some((word) => /\bpytest-xdist\b/.test(word))) return true;
	if (venv === null) return null;
	const folder = resolve(root, venv.folder);
	const sites = venvSitePackages(folder).filter((site) => existsSync(site));
	if (sites.some((site) => existsSync(join(site, "xdist")))) return true;
	return sure && sites.length > 0 && !seesOutside(folder) ? false : null;
};

const installOf = ({ root }: Suite, venv: Venv | null): string => {
	if (existsSync(join(root, "uv.lock"))) return "uv add --dev pytest-xdist";
	if (existsSync(join(root, "poetry.lock")))
		return "poetry add --group dev pytest-xdist";
	return `${venv?.python ?? "python"} -m pip install pytest-xdist`;
};

/** The suite with `-n auto` right after pytest, in the place of any `-n` of its own. */
const withAuto = ({ words, at }: Suite): string[] => {
	const args = words.slice(at + 1);
	const taken = new Set(
		askedIn(args).flatMap(({ at: i, length }) =>
			length === 1 ? [i] : [i, i + 1],
		),
	);
	return [
		...words.slice(0, at + 1),
		"-n",
		"auto",
		...args.filter((_, i) => !taken.has(i)),
	];
};

const COMPARE =
	"Tests that share files, a port or a database can fail when they run at once, so run the suite both ways and compare the results before you save it.";

/** One reason for a single core, and what changes it. */
type Reason = { readonly why: string | null; readonly how: string };

/** What pytest-xdist needs, or null when it is there. */
const xdistReason = (suite: Suite, venv: Venv | null): Reason | null => {
	const there = hasXdist(suite, venv);
	if (there) return null;
	return there === null
		? { why: null, how: "install pytest-xdist if it is not there" }
		: {
				why: `pytest-xdist is not installed in ${venv?.folder}`,
				how: `run \`${installOf(suite, venv)}\``,
			};
};

/** Every option pytest gets, in the order it reads them. */
const optionsOf = (
	{ root, words, at }: Suite,
	env: NodeJS.ProcessEnv,
): string[] => [
	...addopts(root),
	...optionWords(env.PYTEST_ADDOPTS ?? ""),
	...words.slice(at + 1),
];

// Another config file or root (its addopts are not read here), another plugin that runs
// tests at once (pytest-parallel), pytest-xdist turned off on purpose.
const UNSURE =
	/^(?:-[qsvxl]*c|--(?:config-file|rootdir|workers|tests-per-worker)(?:=|$)|(?:-p)?no:xdist$)/;

/** True when a folder below the root on the way to `path` has a pytest config, which
    pytest may read in the place of the root's. */
const hasOwnConfig = (root: string, path: string): boolean => {
	const parts = path.split(/[\\/]/).filter((part) => part && part !== ".");
	return parts.some((_, i) =>
		CONFIGS.some((file) =>
			existsSync(resolve(root, ...parts.slice(0, i + 1), file)),
		),
	);
};

/** True when `options` may decide what runs in a way that is not read here. */
const isUnsure = ({ root }: Suite, options: readonly string[]): boolean =>
	options.some(
		(word) =>
			UNSURE.test(word) || (!word.startsWith("-") && hasOwnConfig(root, word)),
	);

/** What `-n` needs, or null when it asks for more than one process. */
const processReason = (
	suite: Suite,
	options: readonly string[],
): Reason | null => {
	const asked = processesOf(options);
	if (asked === "more") return null;
	return {
		why: asked === "one" ? "-n asks for one process" : "nothing sets -n",
		how: `set suite.command in ${CONFIG_PATH} to ${JSON.stringify(withAuto(suite))}`,
	};
};

/** The note for `suite`, or null when nothing shows that it uses only one core. */
const noteFor = (suite: Suite, env: NodeJS.ProcessEnv): string | null => {
	const options = optionsOf(suite, env);
	if (isUnsure(suite, options)) return null;
	const reasons = [
		xdistReason(suite, venvOf(suite)),
		processReason(suite, options),
	].filter((reason) => reason !== null);
	const why = reasons.map((r) => r.why).filter((text) => text !== null);
	if (why.length === 0) return null;
	const how = reasons.map((r) => r.how).join(", then ");
	return `pytest: suite.command can only use one core: ${why.join(" and ")}. To use more, ${how}. ${COMPARE}`;
};

/** Doctor's note on the configured suite of the repository at `root`, or null when there
    is nothing sure to say: no suite, no pytest in it, or one that uses more cores. */
export const pytestNote = (
	root: string,
	read: ConfigRead,
	env: NodeJS.ProcessEnv,
): string | null => {
	const words = read.kind === "valid" ? read.config.suite.command : null;
	if (words === null) return null;
	const call = pytestCallOf(words);
	return call === null ? null : noteFor({ root, words, ...call }, env);
};
