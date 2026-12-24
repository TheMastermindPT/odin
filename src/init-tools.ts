// init-tools.ts: the optional tools `odin init` lists in `data.tools`: those that would
// help this repository and are missing, at most MOST, the most useful first. Init only
// lists them: the /odin:init skill asks the developer and runs what they pick.
//
// Each rule says what its tool adds and which repositories it helps, read from the file
// list, the git remotes and the config. A tool counts as there when doctor finds it
// (doctor-tools.ts toolsOf), when it is in a node_modules/.bin of the repository, or when
// a package.json names it: then the dependencies are only not installed yet.
//
// The install commands are doctor-tools.ts's. A project linter is added with the package's
// own package manager (package-manager.ts), in the package that holds the files the rule
// is about; when several packages hold such files, only the developer can say where it
// goes, so there is no command, only the page.
//
// Left out on purpose: biome and eslint, because the choice of a linter is the project's
// own; and ast-grep where JavaScript or TypeScript tests are.
//
// Importable: helpfulTools, HelpfulTool.

import { join } from "node:path";
import type { OdinConfig } from "../skills/_shared/odin-config.mjs";
import { isJs } from "../skills/_shared/runners.mjs";
import {
	isLockfile,
	isSource,
	isTest,
	isToolConfig,
} from "../skills/_shared/source-vocab.mjs";
import {
	inFolders,
	installFor,
	PROJECT_LINTERS,
	type ToolName,
	toolsOf,
} from "./doctor-tools.ts";
import { addStart } from "./package-manager.ts";
import { type Manifest, manifestOf } from "./project-text.ts";
import { readGit } from "./status-git.ts";
import { isOwn, packageFolders, toolFolders } from "./tool-folders.ts";

const MOST = 5;

export type HelpfulTool = {
	readonly name: string;
	/** What it adds, on one line. */
	readonly adds: string;
	/** The install command, or null when there is none for this system or this
	    repository: then see `page`. */
	readonly install: string | null;
	readonly page: string;
	/** Where to run `install`, from the root (`.`); null when any folder will do, or when
	    there is no command. */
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

type PathTest = (path: string) => boolean;

const some =
	(test: PathTest) =>
	({ paths }: Facts): boolean =>
		paths.some(test);

/** JavaScript or TypeScript code of the project: no tool's config file, nothing under a
    docs folder. */
const isJsCode: PathTest = (path) =>
	isJs(path) && !isToolConfig(path) && !/(^|\/)docs?\//i.test(path);
const isJsTest: PathTest = (path) => isJsCode(path) && isTest(path);

type Rule = {
	readonly name: ToolName;
	readonly adds: string;
	readonly helps: (facts: Facts) => boolean;
	/** For a project linter: the files it is about. */
	readonly about?: PathTest;
};

/** The rule of a project linter, which helps where files it is `about` are. */
const linter = (name: ToolName, adds: string, about: PathTest): Rule => ({
	name,
	adds,
	helps: some(about),
	about,
});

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
		helps: (facts) =>
			some(isSource)(facts) &&
			!some((path) => isJs(path) && isTest(path))(facts),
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
	linter(
		"knip",
		"finds files, exports and packages that nothing uses",
		isJsCode,
	),
	linter(
		"depcruise",
		"shows which file imports which, and finds circular imports",
		isJsCode,
	),
	{
		name: "jscpd",
		adds: "finds copied code",
		helps: some((path) => isJsCode(path) || path.endsWith(".py")),
	},
	{
		name: "rg",
		adds: "searches the code faster",
		helps: some(isSource),
	},
	linter(
		"stryker",
		"changes the code in small ways to see whether the tests notice",
		isJsTest,
	),
];

/** True when a git remote is on github.com. */
const onGitHub = ({ root }: Place): boolean => {
	const run = readGit(root, ["config", "--get-regexp", "^remote\\..*\\.url$"]);
	return run.ok && /[/@.]github\.com[:/]/i.test(run.stdout);
};

/** The npm package of each tool a project may hold itself. */
const PACKAGES: { readonly [name in ToolName]?: string } = {
	...PROJECT_LINTERS,
	jscpd: "jscpd",
	"ast-grep": "@ast-grep/cli",
	likec4: "likec4",
};

/** A package of the repository; `manifest` null when its package.json cannot be read. */
type Package = { readonly folder: string; readonly manifest: Manifest | null };

const packagesOf = ({ root }: Place, paths: readonly string[]): Package[] =>
	packageFolders(paths).map((folder) => ({
		folder,
		manifest: manifestOf({ root: join(root, folder) }),
	}));

const DEPENDENCIES = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
];

const isNamed = (name: ToolName, packages: readonly Package[]): boolean => {
	const pkg = PACKAGES[name];
	return (
		pkg !== undefined &&
		packages.some(({ manifest }) =>
			DEPENDENCIES.some((key) => Object.hasOwn(Object(manifest?.[key]), pkg)),
		)
	);
};

/** The packages that hold a file of `paths`: for each file the nearest one above it. */
const holdersOf = (
	paths: readonly string[],
	packages: readonly Package[],
): Package[] => {
	const holders = paths.map((path) =>
		packages.findLast(
			({ folder }) => folder === "" || path.startsWith(`${folder}/`),
		),
	);
	return [...new Set(holders)].filter((holder) => holder !== undefined);
};

type Target = Pick<HelpfulTool, "install" | "page" | "folder">;

/** Where the tool of `rule` goes and how, or null for a project linter that no readable
    package can take. */
const targetOf = (
	{ name, about }: Rule,
	{ root, platform }: Place,
	files: { readonly paths: readonly string[]; readonly packages: Package[] },
): Target | null => {
	if (about === undefined)
		return { ...installFor(name, { platform, add: null }), folder: null };
	const holders = holdersOf(files.paths.filter(about), files.packages);
	const [first, ...others] = holders;
	if (holders.every(({ manifest }) => manifest === null)) return null;
	const folder = first?.folder ?? "";
	const add = addStart({ root, folder });
	const { install, page } = installFor(name, { platform, add });
	return others.length > 0
		? { install: null, page, folder: null }
		: { install, page, folder: folder || "." };
};

/** The tools to list for the repository at `place` (see the header). */
export const helpfulTools = (place: Place): HelpfulTool[] => {
	const { root, config, env } = place;
	const paths = place.paths.filter(isOwn);
	const facts: Facts = { paths, config, github: onGitHub(place) };
	const packages = packagesOf(place, paths);
	const folders = toolFolders(root, paths, config);
	const found = toolsOf(root, env, undefined, folders).filter((t) => t.present);
	const there = new Set(found.map((tool) => tool.name));
	const isMissing = ({ name }: Rule): boolean =>
		!there.has(name) &&
		!isNamed(name, packages) &&
		inFolders(name, { root, env }, folders) === null;
	return RULES.filter((rule) => rule.helps(facts) && isMissing(rule))
		.flatMap((rule) => {
			const target = targetOf(rule, place, { paths, packages });
			const { name, adds } = rule;
			return target === null ? [] : [{ name, adds, ...target }];
		})
		.slice(0, MOST);
};
