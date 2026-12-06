// packet-rules.ts — the repository rules that apply to a slice's touched paths: every
// CLAUDE.md from the repository root down to each touched path's folder, the guidance
// shadow tree's `.odin/guidance/<folder>/architecture.md` for those folders, the
// standing-decision lines of the root CLAUDE.md, and the local check scripts the
// repository declares (package.json scripts, the pyproject.toml tools). Read from the
// working tree; nothing is run.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findSection } from "./markdown.ts";
import type { AbsPath, RepoPath } from "./packet-types.ts";

/** Every folder from the root ("") down to the folder of each of `paths`, sorted. */
const foldersOf = (paths: readonly RepoPath[]): string[] => {
	const folders = new Set([""]);
	for (const path of paths) {
		const parts = path.split("/").slice(0, -1);
		for (let i = 1; i <= parts.length; i++)
			folders.add(parts.slice(0, i).join("/"));
	}
	return [...folders].sort();
};

const under = (folder: RepoPath, name: string) =>
	folder === "" ? name : `${folder}/${name}`;

/** The CLAUDE.md and guidance architecture.md files that apply to `paths`. */
export const ruleFiles = (
	root: AbsPath,
	paths: readonly RepoPath[],
): string[] =>
	foldersOf(paths)
		.flatMap((folder) => [
			under(folder, "CLAUDE.md"),
			under(`.odin/guidance${folder ? `/${folder}` : ""}`, "architecture.md"),
		])
		.filter((rel) => existsSync(join(root, rel)));

/** The `- **key** — rule` lines of the root CLAUDE.md's `## Standing Decisions`
    section, or null when it has none. */
export const standingDecisions = (root: AbsPath): string[] | null => {
	const path = join(root, "CLAUDE.md");
	if (!existsSync(path)) return null;
	const text = readFileSync(path, "utf-8").replace(/\r\n/g, "\n");
	const section = findSection(text, (t) => /^standing decisions$/i.test(t));
	if (!section) return null;
	return section.lines.filter((line) => /^\s*[-*] \*\*/.test(line));
};

const CHECK_SCRIPT =
	/^(?:check|lint|test|typecheck|types|knip|deps|verify|ci|format:check)(?::(?!watch)\S+)?$/;

/** The package manager a repository with package.json uses. */
const packageManager = (root: AbsPath, declared: unknown): string => {
	if (typeof declared === "string" && declared.includes("@"))
		return declared.split("@")[0] ?? "npm";
	if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
	if (existsSync(join(root, "yarn.lock"))) return "yarn";
	return "npm";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The check scripts of package.json, as `<pm> run <name>: <command>`. */
const packageScripts = (root: AbsPath): string[] => {
	const path = join(root, "package.json");
	if (!existsSync(path)) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch {
		return ["package.json: not available: invalid JSON"];
	}
	if (!isRecord(parsed) || !isRecord(parsed.scripts)) return [];
	const pm = packageManager(root, parsed.packageManager);
	return Object.entries(parsed.scripts)
		.filter(
			([name, command]) =>
				CHECK_SCRIPT.test(name) && typeof command === "string",
		)
		.map(([name, command]) => `\`${pm} run ${name}\`: \`${String(command)}\``);
};

const PYPROJECT_TOOLS: readonly (readonly [RegExp, string])[] = [
	[/^\[tool\.pytest\b/m, "pytest"],
	[/^\[tool\.ruff\b/m, "ruff check"],
	[/^\[tool\.mypy\b/m, "mypy"],
	[/^\[tool\.pyright\b/m, "pyright"],
];

/** The tools pyproject.toml configures, as the command each runs. */
const pyprojectTools = (root: AbsPath): string[] => {
	const path = join(root, "pyproject.toml");
	if (!existsSync(path)) return [];
	const text = readFileSync(path, "utf-8");
	return PYPROJECT_TOOLS.filter(([section]) => section.test(text)).map(
		([, tool]) => `\`${tool}\` (pyproject.toml)`,
	);
};

/** The repository's local check commands. */
export const checkScripts = (root: AbsPath): string[] => [
	...packageScripts(root),
	...pyprojectTools(root),
];
