// init-suite.ts: the full-suite command `odin init` proposes in `data.suite`, read from
// the project files at the repository root. It only proposes: `suite.command` is written
// only from `odin init --suite` (suiteWords), never from detection.
//
// The first source that names a suite wins, in this order:
//   package.json scripts.test (not npm's "no test specified" placeholder), run by the
//     package manager its lockfile names: pnpm, yarn, bun, else npm
//   pyproject.toml that names pytest, then a tests/ folder holding test_*.py: pytest,
//     through `uv run` when uv.lock exists
//   Cargo.toml: cargo test
//   go.mod: go test ./...
// A package script also gives its text (`script`), so the developer sees what runs.
//
// Importable: Project, SuiteProposal, detectSuite, suiteWords, textOf, packageManager.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	lineProblem,
	lostBackslash,
	wordsProblem,
} from "../skills/_shared/shell-need.mjs";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { UsageError } from "./contract.ts";

/** What init proposes: the detected words and their source (both null: none), the
    words the config already holds (null: none), and the text of the package script the
    detected words run (null: they run no package script). */
export type SuiteProposal = {
	readonly detected: readonly string[] | null;
	readonly from: string | null;
	readonly configured: readonly string[] | null;
	readonly script: string | null;
};

/** The project detection reads: its top folder and its files (`/`-separated). */
export type Project = {
	readonly root: string;
	readonly paths: readonly string[];
};

type Found = {
	readonly words: readonly string[];
	readonly from: string;
	readonly script?: string;
};
type Source = (project: Project) => Found | null;

const NPM_PLACEHOLDER = "no test specified";
const LOCKFILES: readonly (readonly [string, string])[] = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lockb", "bun"],
	["bun.lock", "bun"],
];

/** Where the project's own files are read: its top folder. */
type Rooted = Pick<Project, "root">;

/** True when `file` (from the root) exists in the project. */
const has = ({ root }: Rooted, file: string): boolean =>
	existsSync(join(root, file));

/** The text of `file` (from the root), or undefined when it cannot be read. */
export const textOf = ({ root }: Rooted, file: string): string | undefined => {
	try {
		return readFileSync(join(root, file), "utf-8");
	} catch {
		return undefined;
	}
};

/** `package.json`'s `scripts.test`, or undefined when there is none or it is not text. */
const testScript = (project: Project): string | undefined => {
	const text = textOf(project, "package.json");
	if (text === undefined) return undefined;
	try {
		const test = JSON.parse(text)?.scripts?.test;
		return typeof test === "string" ? test : undefined;
	} catch {
		return undefined;
	}
};

/** The package manager the project's lockfile names; npm without one. */
export const packageManager = (project: Rooted): string =>
	LOCKFILES.find(([lock]) => has(project, lock))?.[1] ?? "npm";

const fromPackageJson: Source = (project) => {
	const script = testScript(project);
	if (script === undefined || script.trim() === "") return null;
	if (script.includes(NPM_PLACEHOLDER)) return null;
	return {
		words: [packageManager(project), "test"],
		from: "package.json scripts.test",
		script,
	};
};

const pytest = (project: Project): readonly string[] =>
	has(project, "uv.lock") ? ["uv", "run", "pytest"] : ["pytest"];

const fromPyproject: Source = (project) =>
	/\bpytest\b/.test(textOf(project, "pyproject.toml") ?? "")
		? { words: pytest(project), from: "pyproject.toml pytest" }
		: null;

const PYTEST_FILE = /^tests\/(?:.+\/)?test_[^/]*\.py$/;

const fromTestsFolder: Source = (project) =>
	project.paths.some((path) => PYTEST_FILE.test(path))
		? { words: pytest(project), from: "tests/test_*.py" }
		: null;

const fromMarker =
	(file: string, words: readonly string[]): Source =>
	(project) =>
		has(project, file) ? { words, from: file } : null;

const SOURCES: readonly Source[] = [
	fromPackageJson,
	fromPyproject,
	fromTestsFolder,
	fromMarker("Cargo.toml", ["cargo", "test"]),
	fromMarker("go.mod", ["go", "test", "./..."]),
];

/** The suite proposal for `project`, with the words the config holds (`configured`). */
export const detectSuite = (
	project: Project,
	configured: readonly string[] | null,
): SuiteProposal => {
	for (const source of SOURCES) {
		const found = source(project);
		if (found !== null)
			return {
				detected: found.words,
				from: found.from,
				configured,
				script: found.script ?? null,
			};
	}
	return { detected: null, from: null, configured, script: null };
};

// A control character (a newline, a carriage return, a tab inside quotes...) in a word.
const CONTROL = /\p{Cc}/u;

/** Throws when `line` would lose a backslash or needs a shell, or when its `words` are
    refused, as `odin queue` would refuse them (shell-need.mjs). */
const requireNoShell = (line: string, words: readonly string[]): void => {
	const found = wordsProblem(words);
	const problem =
		lostBackslash(line) ??
		lineProblem(line) ??
		(found && `word ${found.at + 1} ${found.problem}`);
	if (problem !== null) throw new UsageError(`--suite: ${problem}`);
};

/** The words of `--suite`'s line, split as odin reads command lines (shell-word.mjs);
    a blank line, an empty word, a control character in a word, an open quote, an
    expansion inside double quotes, a backslash that would be lost or a line that needs a
    shell (shell-need.mjs) is a usage error. */
export const suiteWords = (line: string): string[] => {
	let words: string[];
	try {
		words = shellWords(line);
	} catch (error) {
		throw new UsageError(`--suite: ${(error as Error).message}`);
	}
	if (words.length === 0 || words.includes(""))
		throw new UsageError(
			'--suite needs a command of non-empty words, e.g. --suite "pnpm test"',
		);
	if (words.some((word) => CONTROL.test(word)))
		throw new UsageError(
			"--suite: a word holds a control character (a newline, a carriage return...); give the command on one line",
		);
	requireNoShell(line, words);
	return words;
};
