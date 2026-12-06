// packet-rules.ts — the repository rules that apply to a slice's touched paths: every
// AGENTS.md and CLAUDE.md from the repository root down to each touched path's folder
// (a CLAUDE.md that only says `@AGENTS.md` beside an AGENTS.md listed once, as the
// AGENTS.md: agents-shim.mjs), the guidance shadow tree's
// `.odin/guidance/<folder>/architecture.md` for those folders, the standing-decision
// lines of the root CLAUDE.md (AGENTS.md when CLAUDE.md is a shim or absent), and the local check scripts the
// repository declares (package.json scripts, the pyproject.toml tools). Read from the
// working tree, or (ruleFilesIn) from any RuleTree, such as a commit's tree; nothing is
// run.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isAgentsShim } from "../skills/_shared/agents-shim.mjs";
import {
	guidanceFileOf,
	INLINE_GUIDE,
} from "../skills/_shared/guidance-paths.mjs";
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

/** What the packet says when no rule file applies. */
export const NO_RULE_FILES =
	"none found (no AGENTS.md, CLAUDE.md or .odin/guidance architecture.md)";

/** What the packet says when the root has no standing decisions. */
export const NO_STANDING_DECISIONS =
	"- none (no `## Standing Decisions` section in the root CLAUDE.md or AGENTS.md)";

/** True when the file at `path` is a CLAUDE.md that only points at AGENTS.md. */
const isShimFile = (path: string): boolean =>
	isAgentsShim(readFileSync(path, "utf-8"));

/** Where rule files are looked up: whether a repository path is there, and its text. */
export type RuleTree = {
	readonly has: (path: RepoPath) => boolean;
	readonly read: (path: RepoPath) => string;
};

/** The working tree at `root`. */
const workingTree = (root: AbsPath): RuleTree => ({
	has: (path) => existsSync(join(root, path)),
	read: (path) => readFileSync(join(root, path), "utf-8"),
});

/** A folder's AGENTS.md and CLAUDE.md that exist, a CLAUDE.md shim left out when its
    AGENTS.md is there (it would list the same rules twice). */
const folderRules = (tree: RuleTree, folder: RepoPath): string[] => {
	const agents = guidanceFileOf(folder, "inline");
	const claude = under(folder, "CLAUDE.md");
	const hasAgents = tree.has(agents);
	const hasClaude = tree.has(claude);
	return [
		...(hasAgents ? [agents] : []),
		...(hasClaude && !(hasAgents && isAgentsShim(tree.read(claude)))
			? [claude]
			: []),
	];
};

/** The AGENTS.md, CLAUDE.md and guidance architecture.md files of `tree` that apply to
    `paths`. */
export const ruleFilesIn = (
	tree: RuleTree,
	paths: readonly RepoPath[],
): string[] =>
	foldersOf(paths).flatMap((folder) => {
		const shadow = guidanceFileOf(folder, "shadow");
		return [
			...folderRules(tree, folder),
			...(tree.has(shadow) ? [shadow] : []),
		];
	});

/** The AGENTS.md, CLAUDE.md and guidance architecture.md files that apply to `paths`,
    read from the working tree at `root`. */
export const ruleFiles = (
	root: AbsPath,
	paths: readonly RepoPath[],
): string[] => ruleFilesIn(workingTree(root), paths);

/** The root file that holds the standing decisions: CLAUDE.md, or AGENTS.md when
    CLAUDE.md is a shim or absent; null when neither is there. */
const decisionsFile = (root: AbsPath): string | null => {
	const claude = join(root, "CLAUDE.md");
	const agents = join(root, INLINE_GUIDE);
	if (existsSync(claude) && !isShimFile(claude)) return claude;
	return existsSync(agents) ? agents : existsSync(claude) ? claude : null;
};

/** The `- **key** — rule` lines of the root CLAUDE.md's (or AGENTS.md's, see
    decisionsFile) `## Standing Decisions` section, or null when it has none. */
export const standingDecisions = (root: AbsPath): string[] | null => {
	const path = decisionsFile(root);
	if (path === null) return null;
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
