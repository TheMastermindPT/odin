// odin-config.mjs — the one strict reader of the optional `.odin/config.json` at the
// repository root. A missing file means the zero-config defaults; a link to a missing
// file, or a `.odin` folder link to a missing folder, is not missing. Anything else that is wrong (text that is not JSON, a `version`
// other than 1, an unknown key, a bad entry) is an OdinConfigError naming the problem; it
// is never skipped, since a gate that ignored the file would run what the developer said
// not to (degrade-distinguishes-broken).
// Later waves add their keys here.
//
//   { "version": 1,
//     "runners": [ { "match": "web/tests/e2e/**", "runner": "playwright", "root": "web" } ] }
//
// `runners` overrides runner detection (runners.mjs): the first entry whose `match` (a
// glob from the repository root: `*`, `**` and `?` only) matches a test file names its
// runner (vitest, playwright or pytest) and the folder it runs from (`root`, "." for the
// repository root). The config only chooses among the known runners: it holds no
// command, and an unknown entry key is an error like an unknown top-level key.
//
// Importable: CONFIG_PATH, OdinConfigError, parseOdinConfig, loadOdinConfig, matchesGlob.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_PATH = ".odin/config.json";

const RUNNER_NAMES = ["vitest", "playwright", "pytest"];
const TOP_KEYS = ["version", "runners"];
const ENTRY_KEYS = ["match", "runner", "root"];

/** A config file that cannot be used; its message names the file and the problem. */
export class OdinConfigError extends Error {
	name = "OdinConfigError";
	constructor(problem) {
		super(`${CONFIG_PATH}: ${problem}`);
	}
}

const isObject = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const unknownKey = (where, key) =>
	new OdinConfigError(
		`${where}unknown key ${JSON.stringify(key)}: it may need a newer Odin`,
	);

/** True when `path` is `/`-separated, from the root, and never climbs out of it. */
const NOT_ROOT_RELATIVE = /^$|^\/|\/$|\/\/|^[A-Za-z]:|\\|(?:^|\/)\.\.(?:\/|$)/;
const isRootRelative = (path) => !NOT_ROOT_RELATIVE.test(path);

const isGlob = (match) =>
	typeof match === "string" && isRootRelative(match) && !/[[\]{}!]/.test(match);

const isFolder = (root) =>
	root === "." || (typeof root === "string" && isRootRelative(root));

// Each entry field, in the order it is checked: its test and what it must be.
const FIELDS = [
	[
		"runner",
		(value) => RUNNER_NAMES.includes(value),
		(value) =>
			`must be one of ${RUNNER_NAMES.join(", ")}, got ${JSON.stringify(value)}`,
	],
	[
		"match",
		isGlob,
		() =>
			'must be a glob from the repository root (*, ** and ? only), like "web/tests/e2e/**"',
	],
	[
		"root",
		isFolder,
		() => 'must be a folder from the repository root ("." for the root)',
	],
];

/** One runner entry, checked: `{ match, runner, root }` with `root` `""` for ".". */
const entryOf = (entry, i) => {
	const at = `runners[${i}]`;
	if (!isObject(entry)) throw new OdinConfigError(`${at} must be an object`);
	const extra = Object.keys(entry).find((key) => !ENTRY_KEYS.includes(key));
	if (extra !== undefined) throw unknownKey(`${at}: `, extra);
	const bad = FIELDS.find(([key, ok]) => !ok(entry[key]));
	if (bad) {
		const [key, , needs] = bad;
		throw new OdinConfigError(`${at}.${key} ${needs(entry[key])}`);
	}
	const { match, runner, root } = entry;
	return { match, runner, root: root === "." ? "" : root };
};

/** `text` parsed as JSON; throws an OdinConfigError when it is not JSON. */
const jsonOf = (text) => {
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new OdinConfigError(
			`not valid JSON (${String(error?.message ?? error).split("\n")[0]})`,
		);
	}
};

/** The checked `version`; throws unless it is 1. */
const checkVersion = (config) => {
	if (!("version" in config))
		throw new OdinConfigError('"version" is required (1)');
	if (config.version !== 1)
		throw new OdinConfigError(
			`"version" must be 1, got ${JSON.stringify(config.version)}`,
		);
};

/** The config in `text`, checked: `{ version: 1, runners }`; throws an OdinConfigError
    naming the first problem. */
export const parseOdinConfig = (text) => {
	const config = jsonOf(text);
	if (!isObject(config)) throw new OdinConfigError("must be a JSON object");
	checkVersion(config);
	const extra = Object.keys(config).find((key) => !TOP_KEYS.includes(key));
	if (extra !== undefined) throw unknownKey("", extra);
	const runners = config.runners ?? [];
	if (!Array.isArray(runners))
		throw new OdinConfigError('"runners" must be a list');
	return { version: 1, runners: runners.map(entryOf) };
};

const exists = (path) =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** A link at `path` whose target is missing: lstat sees it, stat does not. */
const isDangling = (path) =>
	exists(path) && statSync(path, { throwIfNoEntry: false }) === undefined;

/** Why a config that read as ENOENT under `root` is still there, or undefined when
    nothing is: a link to a missing file, or a `.odin` folder link to a missing folder. */
const danglingConfig = (root) => {
	if (exists(join(root, CONFIG_PATH))) return "is a link to a missing file";
	if (isDangling(join(root, ".odin")))
		return "folder .odin is a link to a missing folder";
	return undefined;
};

/** The text of `.odin/config.json` under `root`, or undefined when there is no file. A
    file that cannot be read is an error, never the defaults, and so is a dangling link
    on the way to it (danglingConfig): it is there, so it is not "no file"
    (degrade-distinguishes-broken). */
const readConfig = (root) => {
	try {
		return readFileSync(join(root, CONFIG_PATH), "utf-8");
	} catch (error) {
		if (error?.code !== "ENOENT")
			throw new OdinConfigError(`cannot be read (${error?.code ?? error})`);
		const dangling = danglingConfig(root);
		if (dangling !== undefined) throw new OdinConfigError(dangling);
		return undefined;
	}
};

/** The config of the repository at `root`: the defaults when it has no
    `.odin/config.json`, else the file checked (parseOdinConfig), each runner `root` a
    folder that exists. Throws an OdinConfigError otherwise. */
export const loadOdinConfig = (root) => {
	const text = readConfig(root);
	if (text === undefined) return { version: 1, runners: [] };
	const config = parseOdinConfig(text);
	config.runners.forEach((entry, i) => {
		const folder = join(root, entry.root);
		if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
			throw new OdinConfigError(
				`runners[${i}].root ${entry.root} is not a folder`,
			);
	});
	return config;
};

/** The pattern of a glob: `**` any folders (none included), `*` and `?` within one name,
    everything else as written. */
const GLOB_TOKENS = {
	"**/": "(?:[^/]*/)*",
	"**": ".*",
	"*": "[^/]*",
	"?": "[^/]",
};
const globPattern = (glob) =>
	new RegExp(
		`^${glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => GLOB_TOKENS[token] ?? `\\${token}`)}$`,
	);

/** True when the root-relative `path` matches the glob `match`. */
export const matchesGlob = (match, path) => globPattern(match).test(path);
