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
//
// Importable: SuiteProposal, detectSuite, suiteWords.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { UsageError } from "./contract.ts";

/** What init proposes: the detected words and their source (both null: none), and the
    words the config already holds (null: none). */
export type SuiteProposal = {
	readonly detected: readonly string[] | null;
	readonly from: string | null;
	readonly configured: readonly string[] | null;
};

type Found = { readonly words: readonly string[]; readonly from: string };
type Source = (root: string, paths: readonly string[]) => Found | null;

const NPM_PLACEHOLDER = "no test specified";
const LOCKFILES: readonly (readonly [string, string])[] = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lockb", "bun"],
	["bun.lock", "bun"],
];

const readOr = (file: string): string | undefined => {
	try {
		return readFileSync(file, "utf-8");
	} catch {
		return undefined;
	}
};

/** `package.json`'s `scripts.test`, or undefined when there is none or it is not text. */
const testScript = (root: string): string | undefined => {
	const text = readOr(join(root, "package.json"));
	if (text === undefined) return undefined;
	try {
		const test = JSON.parse(text)?.scripts?.test;
		return typeof test === "string" ? test : undefined;
	} catch {
		return undefined;
	}
};

const packageManager = (root: string): string =>
	LOCKFILES.find(([lock]) => existsSync(join(root, lock)))?.[1] ?? "npm";

const fromPackageJson: Source = (root) => {
	const script = testScript(root);
	if (script === undefined || script.trim() === "") return null;
	if (script.includes(NPM_PLACEHOLDER)) return null;
	return {
		words: [packageManager(root), "test"],
		from: "package.json scripts.test",
	};
};

const pytest = (root: string): readonly string[] =>
	existsSync(join(root, "uv.lock")) ? ["uv", "run", "pytest"] : ["pytest"];

const fromPyproject: Source = (root) =>
	/\bpytest\b/.test(readOr(join(root, "pyproject.toml")) ?? "")
		? { words: pytest(root), from: "pyproject.toml pytest" }
		: null;

const PYTEST_FILE = /^tests\/(?:.+\/)?test_[^/]*\.py$/;

const fromTestsFolder: Source = (root, paths) =>
	paths.some((path) => PYTEST_FILE.test(path))
		? { words: pytest(root), from: "tests/test_*.py" }
		: null;

const fromMarker =
	(file: string, words: readonly string[]): Source =>
	(root) =>
		existsSync(join(root, file)) ? { words, from: file } : null;

const SOURCES: readonly Source[] = [
	fromPackageJson,
	fromPyproject,
	fromTestsFolder,
	fromMarker("Cargo.toml", ["cargo", "test"]),
	fromMarker("go.mod", ["go", "test", "./..."]),
];

/** The suite proposal for `root`, whose files are `paths` (`/`-separated). */
export const detectSuite = (
	root: string,
	paths: readonly string[],
	configured: readonly string[] | null,
): SuiteProposal => {
	for (const source of SOURCES) {
		const found = source(root, paths);
		if (found !== null)
			return { detected: found.words, from: found.from, configured };
	}
	return { detected: null, from: null, configured };
};

/** The words of `--suite`'s line, split as odin reads command lines (shell-word.mjs);
    a blank line, an empty word or an open quote is a usage error. */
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
	return words;
};
