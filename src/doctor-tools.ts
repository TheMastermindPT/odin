// doctor-tools.ts — `odin doctor`'s optional-tools tier: which of the tools Odin can use
// are here. Information only: it is never a check, so it never changes the verdict or
// the exit code.
//
// Each tool is looked up: the fixed list on PATH (findCommand,
// skills/_shared/spawn-tool.mjs; agy also where Odin's cross driver finds it,
// resolveAgy), then the project linters Odin reuses in the repository's own
// node_modules/.bin: the root's, else the first of its subfolders' (tool-folders.ts),
// which `folder` then names. Without --tools that is all: nothing is run, no version is
// read.
//
// With --tools (a ToolsProbe):
//   - a present tool on PATH gains `version`, the first line of its own `--version`
//     output, run through spawnToolSync (no shell) with a 5 s timeout. `gh --version`
//     makes no network call; `gh auth status` is never run. agy is never run (its
//     `--version` is not covered by the agy captures): `version: "not probed"`;
//   - a present project linter gains `version` from its package's package.json, read,
//     never run: a repository's own binary is never executed;
//   - a probe that fails or times out gives `version: "unknown (<why>)"`;
//   - an absent tool gains `install`, the command for the platform from INSTALL, or the
//     tool's install page when it has no clean command there. Odin never runs it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findCommand, spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { resolveAgy } from "./cross-drivers.ts";

/** The optional tools looked up on PATH, in the order doctor lists them. */
const ON_PATH = [
	"rg",
	"gh",
	"jscpd",
	"ast-grep",
	"osv-scanner",
	"likec4",
	"agy",
] as const;

/** The project linters Odin reuses, looked up in the repository's node_modules/.bin,
    with the npm package each comes from. */
export const PROJECT_LINTERS = {
	biome: "@biomejs/biome",
	eslint: "eslint",
	depcruise: "dependency-cruiser",
	knip: "knip",
	stryker: "@stryker-mutator/core",
} as const;

export type ToolName = (typeof ON_PATH)[number] | keyof typeof PROJECT_LINTERS;

/** How to install a tool: a command per platform, and its install page for any
    platform without one. */
type Install = {
	readonly win32?: string;
	readonly darwin?: string;
	readonly linux?: string;
	readonly page: string;
};

/** The same command on every platform (an npm tool). */
const everywhere = (command: string, page: string): Install => ({
	win32: command,
	darwin: command,
	linux: command,
	page,
});

/** The install hint of every tool, each checked against the tool's own install docs
    (2026-11-30, through Context7):
    - rg: github.com/BurntSushi/ripgrep README.md, "Installation";
    - gh: github.com/cli/cli docs/install_windows.md, README.md (Homebrew),
      docs/install_linux.md (a package repository to add first, so its page);
    - jscpd: github.com/kucherenko/jscpd README.md;
    - ast-grep: ast-grep.github.io guide/quick-start.md;
    - osv-scanner: github.com/google/osv-scanner docs/installation.md (Linux has only
      `go install` or a release binary, so its page);
    - likec4: github.com/likec4/likec4 docs tooling/cli.mdx;
    - agy: antigravity.google/docs/install (an installer per OS, so its page);
    - the project linters, a dev dependency of the repository: biomejs/biome,
      eslint/eslint, sverweij/dependency-cruiser, knip.dev and stryker-mutator/stryker-js
      install docs. */
const INSTALL: Readonly<Record<ToolName, Install>> = {
	rg: {
		win32: "winget install BurntSushi.ripgrep.MSVC",
		darwin: "brew install ripgrep",
		linux: "sudo apt-get install ripgrep",
		page: "https://github.com/BurntSushi/ripgrep#installation",
	},
	gh: {
		win32: "winget install --id GitHub.cli --source winget",
		darwin: "brew install gh",
		page: "https://github.com/cli/cli/blob/trunk/docs/install_linux.md",
	},
	jscpd: everywhere(
		"npm install -g jscpd",
		"https://github.com/kucherenko/jscpd#installation",
	),
	"ast-grep": {
		win32: "npm i @ast-grep/cli -g",
		darwin: "brew install ast-grep",
		linux: "npm i @ast-grep/cli -g",
		page: "https://ast-grep.github.io/guide/quick-start.html",
	},
	"osv-scanner": {
		win32: "winget install Google.OSVScanner",
		darwin: "brew install osv-scanner",
		page: "https://google.github.io/osv-scanner/installation/",
	},
	likec4: everywhere(
		"npm install --global likec4",
		"https://likec4.dev/tooling/cli/",
	),
	agy: { page: "https://antigravity.google/docs/install?tab=cli" },
	biome: everywhere(
		"npm install --save-dev --save-exact @biomejs/biome",
		"https://biomejs.dev/guides/manual-installation/",
	),
	eslint: everywhere(
		"npm install eslint -D",
		"https://eslint.org/docs/latest/use/getting-started",
	),
	depcruise: everywhere(
		"npm install --save-dev dependency-cruiser",
		"https://github.com/sverweij/dependency-cruiser#install-it",
	),
	knip: everywhere(
		"npm install -D knip typescript @types/node",
		"https://knip.dev/overview/getting-started",
	),
	stryker: everywhere(
		"npm i -D @stryker-mutator/core",
		"https://stryker-mutator.io/docs/stryker-js/getting-started/",
	),
};

/** What --tools asks for: the platform install hints are for, and each version probe's
    timeout (5 s by default). */
export type ToolsProbe = {
	readonly platform: NodeJS.Platform;
	readonly timeoutMs?: number;
};

const PROBE_MS = 5_000;

export type Tool =
	| {
			readonly name: string;
			readonly present: true;
			readonly path: string;
			/** The subfolder a project linter was found in; left out for the root. */
			readonly folder?: string;
			readonly version?: string;
	  }
	| {
			readonly name: string;
			readonly present: false;
			readonly install?: string;
	  };

/** The install command of `name` on `platform`, or null when it has none there. */
const commandOn = (name: ToolName, platform: NodeJS.Platform): string | null =>
	platform === "win32" || platform === "darwin" || platform === "linux"
		? (INSTALL[name][platform] ?? null)
		: null;

/** The install hint of `name` on the probe's platform: its command there, else its
    page. */
const installOf = (name: ToolName, { platform }: ToolsProbe): string =>
	commandOn(name, platform) ?? INSTALL[name].page;

/** An `npm install` line for development packages, as another package manager takes it:
    `add` starts it (`pnpm add -D`). */
const addedWith = (add: string, command: string): string =>
	[
		add,
		...(command.includes("--save-exact") ? ["-E"] : []),
		...command
			.split(" ")
			.slice(2)
			.filter((word) => !word.startsWith("-")),
	].join(" ");

/** How to get the missing tool `name`, for `odin init`: its command on `platform` (null:
    none there) and its page. `add` starts the command for a project linter when the
    project does not use npm (null: it does). */
export const installFor = (
	name: ToolName,
	{
		platform,
		add,
	}: { readonly platform: NodeJS.Platform; readonly add: string | null },
): { readonly install: string | null; readonly page: string } => {
	const command = commandOn(name, platform);
	const own = add !== null && command !== null && isLinter(name);
	return {
		install: own ? addedWith(add, command) : command,
		page: INSTALL[name].page,
	};
};

/** The first non-blank line of `text`, trimmed; "" when there is none. */
const firstLine = (text: string): string =>
	text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find(Boolean) ?? "";

/** The first line of `path --version`'s output (no shell, `timeoutMs`), or
    `unknown (<why>)`. */
const versionByRunning = ({
	path,
	env,
	timeoutMs,
}: {
	readonly path: string;
	readonly env: NodeJS.ProcessEnv;
	readonly timeoutMs: number;
}): string => {
	const res = spawnToolSync(path, ["--version"], {
		encoding: "utf-8",
		env,
		timeout: timeoutMs,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ETIMEDOUT") return `unknown (timed out after ${timeoutMs} ms)`;
	if (res.error) return `unknown (${code ?? res.error.message})`;
	if (res.status !== 0)
		return `unknown (${res.status === null ? `killed by ${res.signal}` : `exit ${res.status}`})`;
	return (
		firstLine(String(res.stdout)) ||
		firstLine(String(res.stderr)) ||
		"unknown (no output)"
	);
};

/** The version in `root`'s node_modules/<pkg>/package.json, read, never run. */
const versionByManifest = (root: string, pkg: string): string => {
	try {
		const manifest: unknown = JSON.parse(
			readFileSync(join(root, "node_modules", pkg, "package.json"), "utf-8"),
		);
		const version = (manifest as { version?: unknown } | null)?.version;
		if (typeof version === "string" && version) return version;
	} catch {
		// Unreadable or not JSON: the same unknown as no version.
	}
	return `unknown (no node_modules/${pkg}/package.json version)`;
};

/** Where a tool was found: its file, and the subfolder of a project linter (`""`: the
    root, or a tool on PATH). */
type Place = { readonly path: string; readonly folder: string };

type Probe = (name: ToolName, place: Place) => string;

/** A found tool, with its `version` when probed; a missing one, with its `install`. */
const toolAt = (
	name: ToolName,
	place: Place | null,
	probed?: { readonly probe: ToolsProbe; readonly version: Probe },
): Tool => {
	if (!place)
		return probed
			? {
					name,
					present: false,
					install: installOf(name, probed.probe),
				}
			: { name, present: false };
	return {
		name,
		present: true,
		path: place.path,
		...(place.folder === "" ? {} : { folder: place.folder }),
		...(probed ? { version: probed.version(name, place) } : {}),
	};
};

const onPath = (name: ToolName, env: NodeJS.ProcessEnv): Place | null => {
	const path = name === "agy" ? resolveAgy(env) : findCommand(name, { env });
	return path ? { path, folder: "" } : null;
};

/** The tool `name` in the node_modules/.bin of the first of `folders` (from `root`) that
    has it. */
export const inFolders = (
	name: ToolName,
	{ root, env }: { readonly root: string; readonly env: NodeJS.ProcessEnv },
	folders: readonly string[],
): Place | null => {
	for (const folder of folders) {
		const file = join(root, folder, "node_modules", ".bin", name);
		const path = findCommand(file, { env });
		if (path) return { path, folder };
	}
	return null;
};

const isLinter = (name: string): name is keyof typeof PROJECT_LINTERS =>
	Object.hasOwn(PROJECT_LINTERS, name);

/** The version probe of the tools in `root` with `env`: agy never runs, a linter's
    package.json is read, any other tool runs `--version`. */
const versionProbe =
	(root: string, env: NodeJS.ProcessEnv, probe: ToolsProbe): Probe =>
	(name, { path, folder }) => {
		if (name === "agy") return "not probed";
		if (isLinter(name))
			return versionByManifest(join(root, folder), PROJECT_LINTERS[name]);
		return versionByRunning({
			path,
			env,
			timeoutMs: probe.timeoutMs ?? PROBE_MS,
		});
	};

/** Every tool in list order, from `env`'s PATH and the node_modules/.bin of `folders`
    (from `root`; toolFolders); with `probe` (--tools), each with its version or install
    hint. */
export const toolsOf = (
	root: string,
	env: NodeJS.ProcessEnv,
	probe?: ToolsProbe,
	folders: readonly string[] = [""],
): Tool[] => {
	const probed = probe && { probe, version: versionProbe(root, env, probe) };
	return [
		...ON_PATH.map((name) => toolAt(name, onPath(name, env), probed)),
		...Object.keys(PROJECT_LINTERS)
			.filter(isLinter)
			.map((name) =>
				toolAt(name, inFolders(name, { root, env }, folders), probed),
			),
	];
};

/** ` (in web)` for a tool found in a subfolder, else nothing. */
const inFolder = (tool: Tool): string =>
	tool.present && tool.folder !== undefined ? ` (in ${tool.folder})` : "";

const named = (tools: readonly Tool[]): string =>
	tools.length > 0
		? tools.map((t) => `${t.name}${inFolder(t)}`).join(", ")
		: "none";

const INFO = "info".padEnd(7);

/** `info    tools: present rg, gh; absent jscpd`, in list order. */
export const toolsLine = (tools: readonly Tool[]): string =>
	`${INFO} tools: present ${named(tools.filter((t) => t.present))}; absent ${named(tools.filter((t) => !t.present))}`;

/** With --tools, one line per tool: `info    rg: ripgrep 14.1.1` or `info    gh:
    absent; install: brew install gh`. None for a tool that was not probed. */
export const toolLines = (tools: readonly Tool[]): string[] =>
	tools.flatMap((tool) => {
		if (tool.present)
			return tool.version === undefined
				? []
				: [`${INFO} ${tool.name}: ${tool.version}${inFolder(tool)}`];
		return tool.install === undefined
			? []
			: [`${INFO} ${tool.name}: absent; install: ${tool.install}`];
	});
