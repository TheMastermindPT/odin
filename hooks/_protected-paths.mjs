// _protected-paths.mjs — the paths outside a git folder that a write must not change
// unasked, for the outward-action hook's write guard (_git-folder.mjs owns the one
// mechanism: every shell, PowerShell and file-tool write target goes through it). A
// write to one of these can turn a guard off or make a tool run a command later:
//
//   Claude Code configuration        everything under `.claude/` but
//                                    `.claude/projects/` (memory, transcripts), in a
//                                    project or the home folder; `.mcp.json`,
//                                    `~/.claude.json`
//   the plugin's own folder          the folder this hook runs from (its parent), so
//                                    its hooks and the modules they load
//   the user's git configuration     `~/.gitconfig`, `~/.config/git/config` (or
//                                    `$XDG_CONFIG_HOME/git/config`)
//   git hooks folders                `.husky/`, `.githooks/`, and the folder a
//                                    repository's own `core.hooksPath` names, read from
//                                    its `.git/config` file (no git run)
//
// Two checks: protectedPartsKind judges a path by its own parts (it needs no known
// place, so a computed or unplaced target is judged too); protectedPlaceKind judges a
// resolved absolute path against the folders above. Each returns what the path is,
// or null.
//
// protectedInsideKind judges a folder that a removal, rename or extraction
// reaches: it asks when the folder holds a protected path.
//
// protectedNameKind judges a path whose folder is a variable by its last part.
//
// Importable: protectedPartsKind, protectedPlaceKind, protectedInsideKind,
// protectedNameKind.

import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isNetworkPath, realPath } from "../skills/_shared/real-path.mjs";

const isWindows = process.platform === "win32";
const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));

const CLAUDE_FILES = "Claude Code configuration";
const PLUGIN_FILES = "the odin plugin's own folder";
const GIT_CONFIG = "the user's git configuration";
const GIT_HOOKS = "a git hooks folder";

/** A path's parts, `/`-separated and normalized, each as the file system names it:
    Windows ignores case and drops trailing dots and spaces. */
const namesOf = (path) =>
	posix
		.normalize(path.replaceAll("\\", "/"))
		.split("/")
		.filter((part) => part !== "")
		.map((part) =>
			isWindows ? part.replace(/[. ]+$/, "").toLowerCase() : part,
		);

const HOOK_FOLDERS = new Set([".husky", ".githooks"]);
// Claude Code's own config files, wherever they are.
const CLAUDE_CONFIG_FILES = new Set([".mcp.json", ".claude.json"]);

/** Is the part at `at` a `.claude` folder whose content is configuration? Only
    `.claude/projects/` (session memory and transcripts) is not. */
const isClaudeConfig = (names, at) =>
	names[at] === ".claude" && names[at + 1] !== "projects";

/** What `path` is by its own parts (a `.husky` or `.githooks` folder, Claude Code
    configuration), or null. Matched in any case on every system: on a
    case-sensitive one `.CLAUDE` is another folder, but asking there costs only a
    rare false alarm, while missing it on a case-insensitive volume is a gap. */
export function protectedPartsKind(path) {
	const names = namesOf(path).map((name) => name.toLowerCase());
	if (names.some((name) => HOOK_FOLDERS.has(name))) return GIT_HOOKS;
	const claude =
		CLAUDE_CONFIG_FILES.has(names.at(-1) ?? "") ||
		names.some((_, at) => isClaudeConfig(names, at));
	return claude ? CLAUDE_FILES : null;
}

/** Is `path` the folder `dir` or inside it, as written or by real paths? */
function isInside(path, dir) {
	const within = (p, d) => {
		const [inner, outer] = [namesOf(p), namesOf(d)];
		return (
			inner.length >= outer.length &&
			outer.every((name, k) => name === inner[k])
		);
	};
	return within(path, dir) || within(realPath(path), realPath(dir));
}

/** The user's git configuration files. */
function userGitConfigs() {
	const home = homedir();
	const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
	return [join(home, ".gitconfig"), join(xdg, "git", "config")];
}

/** The `core.hooksPath` a git config file's text sets, or null. */
function hooksPathIn(text) {
	let core = false;
	for (const line of text.split(/\r?\n/)) {
		const section = /^\s*\[([^\]\s"]+)/.exec(line);
		if (section) core = section[1].toLowerCase() === "core";
		const value = core && /^\s*hookspath\s*=\s*(.*?)\s*$/i.exec(line);
		if (value) return value[1].replace(/^"(.*)"$/, "$1");
	}
	return null;
}

/** The entry at `path` (lstat), or undefined when there is none or it cannot be
    read: a path through a file (ENOTDIR) or an unreadable folder ends the walk
    there, never throws. A network path is never looked up. */
function entryAt(path) {
	if (isNetworkPath(path)) return undefined;
	try {
		return lstatSync(path, { throwIfNoEntry: false });
	} catch {
		return undefined;
	}
}

/** The git dir of the repository whose top is `top`, or null. */
function gitDirOf(top) {
	const dot = join(top, ".git");
	const info = entryAt(dot);
	if (info?.isDirectory()) return dot;
	try {
		const line = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf-8"));
		if (line === null) return null;
		const dir = resolve(top, line[1]);
		// A linked worktree's config is its common dir's, two folders up.
		return /[\\/]worktrees[\\/][^\\/]+$/.test(dir)
			? dirname(dirname(dir))
			: dir;
	} catch {
		return null;
	}
}

/** The nearest folder above `dir` holding a `.git`, or null. */
function topOf(dir) {
	for (let at = resolve(dir); ; at = dirname(at)) {
		if (entryAt(join(at, ".git"))) return at;
		if (dirname(at) === at) return null;
	}
}

/** The folder the `core.hooksPath` of the repository around `path` names, or null
    when it sets none or its config cannot be read. */
function repositoryHooksPath(path) {
	const top = topOf(dirname(path));
	const gitDir = top === null ? null : gitDirOf(top);
	if (gitDir === null) return null;
	let text;
	try {
		text = readFileSync(join(gitDir, "config"), "utf-8");
	} catch {
		return null;
	}
	const hooksPath = hooksPathIn(text);
	if (hooksPath === null || hooksPath === "") return null;
	return resolve(top, hooksPath.replace(/^~(?=[\\/]|$)/, homedir()));
}

/** What the absolute path `path` is (the plugin's own folder, the user's git
    configuration, the repository's `core.hooksPath` folder), or null. */
export function protectedPlaceKind(path) {
	if (isInside(path, PLUGIN_ROOT)) return PLUGIN_FILES;
	const configs = userGitConfigs();
	if (configs.some((file) => isInside(path, file))) return GIT_CONFIG;
	const hooks = repositoryHooksPath(path);
	return hooks !== null && isInside(path, hooks) ? GIT_HOOKS : null;
}

/** What a path whose folder is unknown (a variable left unexpanded) is by its
    last part alone (`$X/.gitconfig`), or null. */
export function protectedNameKind(path) {
	const last = namesOf(path).at(-1) ?? "";
	if (last === ".gitconfig") return GIT_CONFIG;
	return protectedPartsKind(path);
}

// The names whose presence in a folder makes removing, renaming or extracting
// into that folder reach a protected path.
const PROTECTED_CHILDREN = [
	".claude",
	".husky",
	".githooks",
	".mcp.json",
	".claude.json",
	".gitconfig",
];

/** The protected locations that are not judged by their parts alone. */
function placedLocations(dir) {
	const hooks = repositoryHooksPath(join(dir, "x"));
	return [
		[PLUGIN_ROOT, PLUGIN_FILES],
		...userGitConfigs().map((file) => [file, GIT_CONFIG]),
		[join(homedir(), ".claude"), CLAUDE_FILES],
		...(hooks === null ? [] : [[hooks, GIT_HOOKS]]),
	];
}

/** What protected path the folder `dir` holds (a protected child, or a protected
    location inside it), for a removal, rename or extraction there; or null. */
export function protectedInsideKind(dir) {
	for (const name of PROTECTED_CHILDREN) {
		const child = join(dir, name);
		if (!entryAt(child)) continue;
		const kind = protectedPartsKind(child) ?? protectedPlaceKind(child);
		if (kind !== null) return kind;
	}
	const found = placedLocations(dir).find(([location]) =>
		isInside(location, dir),
	);
	return found?.[1] ?? null;
}
