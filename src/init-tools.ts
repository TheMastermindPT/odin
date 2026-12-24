// init-tools.ts: the optional tools `odin init` lists in `data.tools`: those that would
// help this repository and are missing, at most MOST, the most useful first. Init only
// lists them: the /odin:init skill asks the developer and runs what they pick.
//
// Each rule says what its tool adds and which repositories it helps, read from the file
// list, the git remotes and the config. A tool counts as there when doctor finds it
// (doctor-tools.ts toolsOf), or, for a package of the project, when a package.json names
// it: then the dependencies are only not installed yet. The install commands are
// doctor-tools.ts's; a package of the project is added with the package manager its
// lockfile names, in the project folder nearest to the root.
//
// Left out on purpose: biome and eslint, because the choice of a linter is the project's
// own; and ast-grep where JavaScript or TypeScript tests are.
//
// Importable: helpfulTools, HelpfulTool.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { OdinConfig } from "../skills/_shared/odin-config.mjs";
import { isJs } from "../skills/_shared/runners.mjs";
import {
	isLockfile,
	isSource,
	isTest,
} from "../skills/_shared/source-vocab.mjs";
import {
	installFor,
	isLinter,
	PROJECT_LINTERS,
	type ToolName,
	toolsOf,
} from "./doctor-tools.ts";
import { packageManager, textOf } from "./init-suite.ts";
import { readGit } from "./status-git.ts";
import { isOwn, packageFolders, toolFolders } from "./tool-folders.ts";

const MOST = 5;

export type HelpfulTool = {
	readonly name: string;
	/** What it adds, on one line. */
	readonly adds: string;
	/** The install command, or null when this system has none: then see `page`. */
	readonly install: string | null;
	readonly page: string;
	/** Where to run `install`, from the root (`.`); null when any folder will do. */
	readonly folder: string | null;
};

/** The repository to list tools for, and where they are looked up. */
type Place = {
	readonly root: string;
	/** Its files, from the root, `/`-separated. */
	readonly paths: readonly string[];
	readonly config: OdinConfig;
	readonly env: NodeJS.ProcessEnv;
	readonly platform: NodeJS.Platform;
};

/** What the rules read. */
type Facts = {
	readonly paths: readonly string[];
	readonly config: OdinConfig;
	readonly github: boolean;
};

const some =
	(...tests: readonly ((path: string) => boolean)[]) =>
	({ paths }: Facts): boolean =>
		paths.some((path) => tests.every((test) => test(path)));
const isJscpdSource = (path: string): boolean =>
	isJs(path) || path.endsWith(".py");

type Rule = {
	readonly name: ToolName;
	readonly adds: string;
	readonly helps: (facts: Facts) => boolean;
};

const RULES: readonly Rule[] = [
	{
		name: "agy",
		adds: "runs the second-model review that this repository's config turns on",
		helps: ({ config }) => config.review.cross !== null,
	},
	{
		name: "gh",
		adds: "opens the pull request for you and reads the project's GitHub issues",
		helps: ({ github }) => github,
	},
	{
		name: "ast-grep",
		adds: "finds code by its structure and runs the rules in .odin/rules/",
		helps: (facts) => some(isSource)(facts) && !some(isJs, isTest)(facts),
	},
	{
		name: "osv-scanner",
		adds: "checks the packages in the lockfiles for known security problems (odin scan --audit)",
		helps: some(isLockfile),
	},
	{
		name: "likec4",
		adds: "checks the .c4 architecture model against the code",
		helps: some((path) => /\.(?:c4|likec4)$/.test(path)),
	},
	{
		name: "knip",
		adds: "finds files, exports and packages that nothing uses",
		helps: some(isJs),
	},
	{
		name: "depcruise",
		adds: "shows which file imports which, and finds circular imports",
		helps: some(isJs),
	},
	{
		name: "jscpd",
		adds: "finds copied code",
		helps: some(isJscpdSource),
	},
	{
		name: "rg",
		adds: "searches the code faster",
		helps: some(isSource),
	},
	{
		name: "stryker",
		adds: "changes the code in small ways to see whether the tests notice",
		helps: some(isJs, isTest),
	},
];

/** True when a git remote is on github.com. */
const onGitHub = ({ root }: Place): boolean => {
	const run = readGit(root, ["config", "--get-regexp", "^remote\\..*\\.url$"]);
	return run.ok && /[/@.]github\.com[:/]/i.test(run.stdout);
};

type Manifest = { readonly [key: string]: unknown };

/** A project folder, from the repository's `root`. */
type Project = { readonly root: string; readonly folder: string };

/** The package.json in `folder`, or null when it cannot be read or is no object. */
const manifestIn = ({ root, folder }: Project): Manifest | null => {
	try {
		const text = textOf({ root: join(root, folder) }, "package.json") ?? "";
		const parsed: unknown = JSON.parse(text);
		return typeof parsed === "object" ? (parsed as Manifest | null) : null;
	} catch {
		return null;
	}
};

const names = (manifest: Manifest | null, pkg: string): boolean =>
	["dependencies", "devDependencies"].some((key) =>
		Object.hasOwn(Object(manifest?.[key]), pkg),
	);

/** How `folder` adds a development package, or null for npm: by the lockfile there, else
    the root's. */
const addIn = ({ root, folder }: Project): string | null => {
	const own = join(root, folder);
	const there = packageManager({ root: own });
	const manager = there === "npm" ? packageManager({ root }) : there;
	if (manager === "npm") return null;
	const workspace =
		manager === "pnpm" && existsSync(join(own, "pnpm-workspace.yaml"));
	return workspace ? "pnpm add -w -D" : `${manager} add -D`;
};

/** The project's own packages: which are named already, and where a new one goes (null:
    no package.json that can be read). */
const projectOf = ({ root, paths }: Place) => {
	const found = packageFolders(paths).map((folder) => ({
		folder,
		manifest: manifestIn({ root, folder }),
	}));
	const [first] = found;
	return {
		folder: first?.manifest ? first.folder : null,
		has: (name: ToolName): boolean =>
			isLinter(name) &&
			found.some(({ manifest }) => names(manifest, PROJECT_LINTERS[name])),
	};
};

/** The tools to list for the repository at `place` (see the header). */
export const helpfulTools = (place: Place): HelpfulTool[] => {
	const { root, config, env, platform } = place;
	const paths = place.paths.filter(isOwn);
	const facts: Facts = { paths, config, github: onGitHub(place) };
	const project = projectOf(place);
	const { folder } = project;
	const tools = toolsOf(root, env, undefined, toolFolders(root, paths, config));
	const there = new Set(tools.filter((t) => t.present).map((t) => t.name));
	const isMissing = ({ name }: Rule): boolean =>
		!there.has(name) && !project.has(name);
	const fits = ({ name }: Rule): boolean => !isLinter(name) || folder !== null;
	const add = folder === null ? null : addIn({ root, folder });
	return RULES.filter(
		(rule) => rule.helps(facts) && isMissing(rule) && fits(rule),
	)
		.slice(0, MOST)
		.map(({ name, adds }) => ({
			name,
			adds,
			...installFor(name, { platform, add }),
			folder: isLinter(name) ? folder || "." : null,
		}));
};
