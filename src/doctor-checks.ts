// doctor-checks.ts — the checks of `odin doctor` (doctor.ts), each one ok, problem or
// unknown. Unknown is never ok: a check that cannot tell says so. Each check reads what
// its owning module reads, through that module: the config through odin-config.mjs,
// the lane limits through lane.mjs (runners: doctor-runners.ts; Python:
// doctor-python.ts). Nothing here writes or runs anything but git's read-only calls.
//
// node, git, longpaths, autocrlf and guidance are pure judges of facts the caller
// gathers (so a Windows-only or a missing-git case is testable anywhere); config and
// lanes read the repository at `root`.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadLaneThresholds } from "../skills/_shared/lane.mjs";
import {
	MIN_NODE_MAJOR,
	meetsNodeFloor,
} from "../skills/_shared/node-floor.mjs";
import {
	CONFIG_PATH,
	DEFAULT_MATURITY,
	findOdinConfig,
	loadOdinConfig,
	type OdinConfig,
	OdinConfigError,
	parseConfigJson,
} from "../skills/_shared/odin-config.mjs";
import { commandProblems } from "../skills/_shared/shell-need.mjs";
import {
	LANE_CONFIG_FILE,
	LANE_CONFIG_FILES,
} from "../skills/_shared/source-vocab.mjs";
import { type GitRun, gitProblem, noRepoFix } from "./git.ts";
import {
	countStates,
	type GuidanceFile,
	type GuidanceReport,
	NOT_TRACKED,
} from "./guidance-staleness.ts";
import { detectMutation, mutationHint } from "./init-mutation.ts";

export const CHECK_IDS = [
	"node",
	"git",
	"longpaths",
	"autocrlf",
	"runners",
	"config",
	"python",
	"ast_grep",
	"lanes",
	"guidance",
	"odin_ignore",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** Worst last: the order `worst` reads. */
export const CHECK_STATUSES = ["ok", "unknown", "problem"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export type Check = {
	readonly id: CheckId;
	readonly status: CheckStatus;
	/** One line. */
	readonly summary: string;
	/** Supporting lines, left out when there are none. */
	readonly detail?: readonly string[];
};

/** The repository's files (paths from its root, `/`), or why they cannot be listed. */
export type FileList =
	| { readonly paths: readonly string[] }
	| { readonly why: string };

export const check = (
	id: CheckId,
	status: CheckStatus,
	summary: string,
	detail: readonly string[] = [],
): Check =>
	detail.length > 0
		? { id, status, summary, detail: [...detail] }
		: { id, status, summary };

/** The worst of `statuses` (problem, then unknown, then ok); ok for none. */
export const worst = (statuses: readonly CheckStatus[]): CheckStatus =>
	statuses.reduce<CheckStatus>(
		(a, b) => (CHECK_STATUSES.indexOf(b) > CHECK_STATUSES.indexOf(a) ? b : a),
		"ok",
	);

export const plural = (n: number, one: string, many = `${one}s`): string =>
	`${n} ${n === 1 ? one : many}`;

// ---- node -------------------------------------------------------------------------

export type NodeFacts = {
	/** `process.versions.node`. */
	readonly version: string;
	/** `process.features.typescript`: "strip", false, or undefined when not reported. */
	readonly typescript: string | false | undefined;
};

/** Node 24 or newer, with type stripping on (bin/odin runs src/ through it). */
export const nodeCheck = ({ version, typescript }: NodeFacts): Check => {
	const stripping =
		typescript === undefined
			? "not reported"
			: typescript === false
				? "off"
				: `on (${typescript})`;
	const summary = `Node ${version}, type stripping ${stripping}`;
	if (!meetsNodeFloor(version))
		return check(
			"node",
			"problem",
			`${summary}: Odin needs Node ${MIN_NODE_MAJOR} or newer`,
		);
	if (typescript === false)
		return check(
			"node",
			"problem",
			`${summary}: Odin runs its TypeScript through it`,
		);
	if (typescript === undefined) return check("node", "unknown", summary);
	return check("node", "ok", summary);
};

// ---- git --------------------------------------------------------------------------

/** git on PATH (`git --version`) and a repository here (`rev-parse --show-toplevel`). */
export const gitCheck = (version: GitRun, top: GitRun): Check => {
	if (!version.ok) {
		const what = version.status === null ? "git not found" : "git not usable";
		return check("git", "problem", `${what}: ${gitProblem(version)}`);
	}
	if (!top.ok) {
		const fix = noRepoFix(top);
		return check(
			"git",
			"problem",
			`not a git repository: ${gitProblem(top)}`,
			fix === null ? [] : [`fix: ${fix}`],
		);
	}
	return check(
		"git",
		"ok",
		`${version.stdout.trim()}; repository ${top.stdout.trim()}`,
	);
};

/** Windows only: `git config --type=bool --get core.longpaths` must say true. Off
    Windows it is ok, saying "not Windows", so every run lists the same checks. */
export const longpathsCheck = (platform: string, run: GitRun): Check => {
	if (platform !== "win32") return check("longpaths", "ok", "not Windows");
	if (run.status === null)
		return check(
			"longpaths",
			"unknown",
			`core.longpaths not read: ${gitProblem(run)}`,
		);
	const value = run.stdout.trim();
	if (run.ok && value === "true")
		return check("longpaths", "ok", "core.longpaths true");
	const now = run.ok
		? `core.longpaths ${value}`
		: run.status === 1
			? "core.longpaths not set (off)"
			: `core.longpaths unreadable: ${gitProblem(run)}`;
	return check(
		"longpaths",
		"problem",
		`${now}: git fails on paths over 260 characters`,
		["fix: git config --global core.longpaths true"],
	);
};

/** `git config --get core.autocrlf`, as information: Odin reads CRLF and LF alike, so
    any value is ok; only a value git cannot read is unknown. */
export const autocrlfCheck = (run: GitRun): Check => {
	if (run.ok)
		return check(
			"autocrlf",
			"ok",
			`core.autocrlf ${run.stdout.trim()} (Odin reads CRLF and LF alike)`,
		);
	if (run.status === 1)
		return check(
			"autocrlf",
			"ok",
			"core.autocrlf not set (git's default: false)",
		);
	return check(
		"autocrlf",
		"unknown",
		`core.autocrlf unreadable: ${gitProblem(run)}`,
	);
};

// ---- guidance ---------------------------------------------------------------------

const GUIDANCE_STATES = ["fresh", "stale", "uncommitted", "unknown"] as const;

/** One detail line for a file that is not fresh. */
const guidanceDetail = (file: GuidanceFile): string => {
	if (file.state === "stale")
		return `${file.path}: stale (${file.commits} commits since it last changed; threshold ${file.threshold})`;
	if (file.state === "unknown") return `${file.path}: unknown (${file.why})`;
	return `${file.path}: ${file.state}`;
};

/** The guidance files' staleness (guidance-staleness.ts), as information: fresh,
    stale and uncommitted files are all ok (a stale guide is a reminder, never a
    problem), and so is a gitignored file git never committed. Unknown only when git
    cannot read the repository or a file (a broken link included). */
export const guidanceCheck = (report: GuidanceReport): Check => {
	if (report.status === "unknown")
		return check("guidance", "unknown", `guidance unknown (${report.why})`);
	const { files } = report;
	if (files.length === 0) return check("guidance", "ok", "no guidance files");
	const counts = countStates(files);
	const parts = GUIDANCE_STATES.filter((state) => counts[state] > 0).map(
		(state) => `${counts[state]} ${state}`,
	);
	const unreadable = files.some(
		(file) => file.state === "unknown" && file.why !== NOT_TRACKED,
	);
	return check(
		"guidance",
		unreadable ? "unknown" : "ok",
		`${plural(files.length, "guidance file")}: ${parts.join(", ")}`,
		files.filter((file) => file.state !== "fresh").map(guidanceDetail),
	);
};

// ---- .odin/config.json ----------------------------------------------------------

export type ConfigRead =
	| { readonly kind: "absent" }
	| {
			readonly kind: "valid";
			readonly config: OdinConfig;
			/** Each "runners" entry as the file writes it, as JSON. */
			readonly entries: readonly string[];
	  }
	| { readonly kind: "invalid"; readonly message: string };

/** The "runners" entries of a checked config's text, each as its JSON. */
const rawEntries = (text: string): string[] => {
	const parsed = parseConfigJson(text);
	const runners =
		typeof parsed === "object" && parsed !== null && "runners" in parsed
			? parsed.runners
			: [];
	return Array.isArray(runners)
		? runners.map((entry) => JSON.stringify(entry))
		: [];
};

const codeOf = (error: unknown): string | undefined =>
	error instanceof Error && "code" in error ? String(error.code) : undefined;

/** The `.odin/config.json` that counts at `root`, found and checked by odin-config.mjs,
    which throws on a file that is there but cannot be read (a dangling link): invalid,
    never zero-config. */
export const readConfig = (root: string): ConfigRead => {
	try {
		const config = loadOdinConfig(root);
		const { text } = findOdinConfig(root);
		if (text === undefined) return { kind: "absent" };
		return { kind: "valid", config, entries: rawEntries(text) };
	} catch (error) {
		if (error instanceof OdinConfigError)
			return { kind: "invalid", message: error.message };
		const code = codeOf(error);
		if (code === undefined) throw error;
		return {
			kind: "invalid",
			message: `${CONFIG_PATH}: cannot be read (${code})`,
		};
	}
};

/** Whether architectural-review's DB runtime evidence can run, as information: the
    variable `architecture.postgres_stats_env` names, never its value. A name the
    environment holds empty is not set. */
const dbStatsPart = (name: string | null, env: NodeJS.ProcessEnv): string => {
	if (name === null) return "architecture db stats: not configured";
	if ((env[name] ?? "") === "")
		return `architecture db stats: unavailable (${name} is not set)`;
	return `architecture db stats: configured (${name})`;
};

/** A readable config's facts on the config line; no file means the defaults. */
type ConfigFacts = {
	readonly what: string;
	readonly statsEnv: string | null;
	readonly maturity: string;
	readonly entries: readonly string[];
};

const ABSENT_FACTS: ConfigFacts = {
	what: `no ${CONFIG_PATH}: zero-config, runners are detected`,
	statsEnv: null,
	maturity: DEFAULT_MATURITY,
	entries: [],
};

const factsOf = (
	read: Exclude<ConfigRead, { readonly kind: "invalid" }>,
): ConfigFacts => {
	if (read.kind === "absent") return ABSENT_FACTS;
	return {
		what: `${CONFIG_PATH}: ${plural(read.entries.length, "runner entry", "runner entries")}`,
		statsEnv: read.config.architecture.postgres_stats_env,
		maturity: read.config.maturity,
		entries: read.entries,
	};
};

/** The `mutation.command` a project with a mutation tool could set, as information
    (init-mutation.ts); nothing once it is configured. */
const mutationPart = (read: ConfigRead, root: string): string[] => {
	const configured =
		read.kind === "valid" ? read.config.mutation.command : null;
	const hint = mutationHint(detectMutation(root, configured));
	return hint === null ? [] : [hint];
};

const OLD_SHADOW =
	"reprove.shadow changes nothing any more: odin reprove-red always runs both halves, so it can go";

/** The word on a `reprove.shadow` an older config still holds, as information. */
const shadowPart = (read: ConfigRead): string[] =>
	read.kind === "valid" && read.config.reprove.shadow ? [OLD_SHADOW] : [];

/** The config as doctor reports it, its DB stats part read in `env` and its mutation
    part in the project at `root`. Never execute anything from the config: doctor only
    names a command (`suite.command`, `mutation.command`), it runs none. */
export const configCheck = (
	read: ConfigRead,
	{ env, root }: { readonly env: NodeJS.ProcessEnv; readonly root: string },
): Check => {
	if (read.kind === "invalid") return check("config", "problem", read.message);
	const refused = read.kind === "valid" ? commandProblems(read.config) : [];
	if (refused.length > 0) return check("config", "problem", refused.join("; "));
	const facts = factsOf(read);
	const parts = [
		facts.what,
		dbStatsPart(facts.statsEnv, env),
		`maturity: ${facts.maturity} (config)`,
		...mutationPart(read, root),
		...shadowPart(read),
	];
	return check("config", "ok", parts.join("; "), facts.entries);
};

// ---- .odin-lanes.json -------------------------------------------------------------

/** The lane limits through lane.mjs's own loader: its broken detail is a problem. */
export const lanesCheck = (root: string): Check => {
	const thresholds = loadLaneThresholds(root);
	if (thresholds.broken !== undefined)
		return check(
			"lanes",
			"problem",
			`${thresholds.configFile ?? LANE_CONFIG_FILE}: ${thresholds.broken}`,
		);
	const { maxSlices, maxLines, maxFiles } = thresholds.fast;
	const limits = `fast lane up to ${plural(maxSlices, "slice")}, ${maxLines} lines, ${maxFiles} files`;
	const file = LANE_CONFIG_FILES.find((name) =>
		lstatSync(join(root, name), { throwIfNoEntry: false }),
	);
	return check(
		"lanes",
		"ok",
		file === undefined
			? `no lane config: the default limits, ${limits}`
			: `${file}: ${limits}`,
	);
};

// ---- .odin/ external PR review bot ignore hygiene ---------------------------------

const GREPTILE_IGNORE_LINE = /^\s*\.odin(?:\/(?:\*\*|\*)?)?\s*$/;
// CodeRabbit matches path_filters with minimatch against repo-relative paths, not with
// gitignore directory rules: `!.odin/*` stops one level down (`.odin/lessons/x.md`
// stays reviewed). Without minimatch here, only the clearly recursive `!.odin/**` and
// `!.odin/**/*` count as excluding all of .odin/, and only quoted: YAML reads an
// unquoted `!.odin/**` as a `!` tag, not as that string.
const CODERABBIT_EXCLUDE_ITEM = /^(['"])!\.odin\/\*\*(?:\/\*)?\1$/;

const GREPTILE_DETAIL =
	'Greptile (greptile.json or .greptile/config.json): add ".odin/**" to ignorePatterns (newline-separated string)';
const CODERABBIT_DETAIL =
	'CodeRabbit (.coderabbit.yaml): add "!.odin/**" under reviews.path_filters (v2) or reviews.behavior.path_filters (v3)';

type BotConfigSpec = {
	readonly path: string;
	readonly detail: string;
	readonly excludesOdin: (text: string) => boolean;
};

const greptileExcludesOdin = (text: string): boolean => {
	try {
		const parsed: unknown = JSON.parse(text);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed) ||
			typeof (parsed as { ignorePatterns?: unknown }).ignorePatterns !==
				"string"
		) {
			return false;
		}
		return (parsed as { ignorePatterns: string }).ignorePatterns
			.split(/\r?\n/)
			.some((line) => GREPTILE_IGNORE_LINE.test(line));
	} catch {
		return false;
	}
};

const stripYamlComment = (line: string): string => {
	let quote: "'" | '"' | null = null;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote !== null) {
			if (ch === quote) quote = null;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
			return line.slice(0, i);
		}
	}
	return line;
};

// A small indentation walker over the YAML structure (the repo has no YAML parser):
// only the quoted items of `reviews.path_filters` (v2) or `reviews.behavior.path_filters`
// (v3), as a block list or a closed flow list, count. Block scalars (`|`, `>`) and every
// other key are skipped; tab indentation and an unclosed flow list read as "not
// excluded". It does not model anchors, flow mappings, multi-line quoted strings or
// several documents in one file.
// Keys compare component by component: a literal `"reviews.path_filters":` key is one
// component, not the nested path.
const PATH_FILTER_PATHS: readonly (readonly string[])[] = [
	["reviews", "path_filters"],
	["reviews", "behavior", "path_filters"],
];

const isPathFilterPath = (keys: readonly string[]): boolean =>
	PATH_FILTER_PATHS.some(
		(path) =>
			path.length === keys.length && path.every((key, i) => key === keys[i]),
	);
const YAML_MAPPING = /^("[^"]*"|'[^']*'|[^\s"'#:-][^:]*?)\s*:(?:\s+(.*))?$/;
const YAML_ITEM = /^-(?:\s+(.*))?$/;
const BLOCK_SCALAR = /^[|>][-+0-9]*$/;

type YamlFrame = { readonly indent: number; readonly name: string };

type PathFilterWalk = {
	readonly frames: YamlFrame[];
	readonly items: string[];
	scalarIndent: number | null;
	flowList: string | null;
	filterIndent: number | null;
};

const indentOf = (line: string): number =>
	/^[ \t]*/.exec(line)?.[0].length ?? 0;

const unquoteName = (name: string): string =>
	name.replace(/^(["'])(.*)\1$/, "$2");

const flowItems = (list: string): string[] =>
	list
		.replace(/^\[/, "")
		.replace(/\].*$/, "")
		.split(",")
		.map((item) => item.trim());

/** True while `indent` is inside the open block scalar; closes it otherwise. */
const insideBlockScalar = (walk: PathFilterWalk, indent: number): boolean => {
	if (walk.scalarIndent === null) return false;
	if (indent > walk.scalarIndent) return true;
	walk.scalarIndent = null;
	return false;
};

/** Add `line` to the open multi-line flow list; true when one was open. */
const insideFlowList = (walk: PathFilterWalk, line: string): boolean => {
	if (walk.flowList === null) return false;
	walk.flowList += ` ${line.trim()}`;
	if (line.includes("]")) {
		walk.items.push(...flowItems(walk.flowList));
		walk.flowList = null;
	}
	return true;
};

/** Take `line` as an item of the open path_filters block list; closes it otherwise. */
const insideFilterList = (
	walk: PathFilterWalk,
	line: string,
	indent: number,
): boolean => {
	if (walk.filterIndent === null) return false;
	const item = YAML_ITEM.exec(line.trim());
	if (item && indent >= walk.filterIndent) {
		walk.items.push((item[1] ?? "").trim());
		return true;
	}
	walk.filterIndent = null;
	return false;
};

/** Consume a line inside a block scalar, a multi-line flow list or a path_filters
    block list; false when the line belongs to the surrounding structure. */
const continueOpenValue = (
	walk: PathFilterWalk,
	line: string,
	indent: number,
): boolean =>
	insideBlockScalar(walk, indent) ||
	insideFlowList(walk, line) ||
	insideFilterList(walk, line, indent);

/** Open the value after `name:` (`rest`): a block scalar to skip, or a path_filters list. */
const openValue = (
	walk: PathFilterWalk,
	indent: number,
	keys: readonly string[],
	rest: string,
): void => {
	if (BLOCK_SCALAR.test(rest)) walk.scalarIndent = indent;
	else if (!isPathFilterPath(keys)) return;
	else if (rest === "") walk.filterIndent = indent;
	else if (rest.startsWith("[") && rest.includes("]"))
		walk.items.push(...flowItems(rest));
	else if (rest.startsWith("[")) walk.flowList = rest;
};

/** The content of `line` (at `indent`) and the column it starts at: a list item `- x`
    opens a `-` frame and yields `x` at its own column. */
const lineContent = (
	walk: PathFilterWalk,
	line: string,
	indent: number,
): { readonly body: string; readonly indent: number } => {
	const item = YAML_ITEM.exec(line.trim());
	if (!item) return { body: line.trim(), indent };
	walk.frames.push({ indent, name: "-" });
	const body = (item[1] ?? "").trim();
	if (BLOCK_SCALAR.test(body)) walk.scalarIndent = indent;
	return {
		body,
		indent: body === "" ? indent + 1 : line.indexOf(body, indent + 1),
	};
};

const walkPathFilterLine = (walk: PathFilterWalk, rawLine: string): void => {
	const line = stripYamlComment(rawLine);
	if (line.trim() === "") return;
	const lineIndent = indentOf(line);
	if (continueOpenValue(walk, line, lineIndent)) return;
	while ((walk.frames.at(-1)?.indent ?? -1) >= lineIndent) walk.frames.pop();
	const { body, indent } = lineContent(walk, line, lineIndent);
	const mapping = YAML_MAPPING.exec(body);
	if (!mapping) return;
	walk.frames.push({ indent, name: unquoteName(mapping[1]) });
	const keys = walk.frames.map((f) => f.name);
	openValue(walk, indent, keys, (mapping[2] ?? "").trim());
};

// YAML forbids tabs in indentation. Telling those from tabs inside block-scalar text
// needs a full YAML parser, so any line starting with spaces then a tab reads as "not
// excluded": a false warning, never a false clean.
const TAB_INDENT = /^ *\t/m;

const coderabbitExcludesOdin = (text: string): boolean => {
	if (TAB_INDENT.test(text)) return false;
	const walk: PathFilterWalk = {
		frames: [],
		items: [],
		scalarIndent: null,
		flowList: null,
		filterIndent: null,
	};
	for (const rawLine of text.split(/\r?\n/)) walkPathFilterLine(walk, rawLine);
	return walk.items.some((item) => CODERABBIT_EXCLUDE_ITEM.test(item));
};

const BOT_CONFIGS: readonly BotConfigSpec[] = [
	{
		path: "greptile.json",
		detail: GREPTILE_DETAIL,
		excludesOdin: greptileExcludesOdin,
	},
	{
		path: ".greptile/config.json",
		detail: GREPTILE_DETAIL,
		excludesOdin: greptileExcludesOdin,
	},
	{
		path: ".coderabbit.yaml",
		detail: CODERABBIT_DETAIL,
		excludesOdin: coderabbitExcludesOdin,
	},
	{
		path: ".coderabbit.yml",
		detail: CODERABBIT_DETAIL,
		excludesOdin: coderabbitExcludesOdin,
	},
];

type BotConfigProbe =
	| { readonly text: string }
	| "absent"
	| { readonly unreadable: string };

/** Why the config's parent folder cannot hold it, or undefined when it is a folder (or a
    link to one) or is simply absent. A link to a missing folder is broken, not absent. */
const parentProblem = (path: string): string | undefined => {
	try {
		if (lstatSync(path, { throwIfNoEntry: false }) === undefined)
			return undefined;
		const target = statSync(path, { throwIfNoEntry: false });
		if (target === undefined) return "link to a missing folder";
		return target.isDirectory() ? undefined : "ENOTDIR";
	} catch (error) {
		return codeOf(error) ?? "unreadable";
	}
};

const probeBotConfig = (root: string, relPath: string): BotConfigProbe => {
	const parent = dirname(relPath);
	const problem =
		parent === "." ? undefined : parentProblem(join(root, parent));
	if (problem !== undefined) return { unreadable: problem };
	try {
		const path = join(root, relPath);
		if (lstatSync(path, { throwIfNoEntry: false }) === undefined)
			return "absent";
		return { text: readFileSync(path, "utf-8") };
	} catch (error) {
		return { unreadable: codeOf(error) ?? "unreadable" };
	}
};

/** Advisory check for tracked `.odin/` files against external PR review bot configs.
    Never returns `problem`: only warns (as `ok` with detail) when `.odin/` files are
    actually tracked in `files.paths`. */
export const odinIgnoreCheck = (root: string, files: FileList): Check => {
	if ("why" in files)
		return check(
			"odin_ignore",
			"unknown",
			`odin ignore unknown (${files.why})`,
		);
	const trackedCount = files.paths.filter((p) => p.startsWith(".odin/")).length;
	if (trackedCount === 0)
		return check("odin_ignore", "ok", "no tracked .odin/ files");
	const present: { readonly spec: BotConfigSpec; readonly text: string }[] = [];
	const unreadable: { readonly spec: BotConfigSpec; readonly code: string }[] =
		[];
	for (const spec of BOT_CONFIGS) {
		const probe = probeBotConfig(root, spec.path);
		if (probe === "absent") continue;
		if ("text" in probe) present.push({ spec, text: probe.text });
		else unreadable.push({ spec, code: probe.unreadable });
	}
	if (present.length === 0 && unreadable.length === 0) {
		return check(
			"odin_ignore",
			"ok",
			`${trackedCount} tracked .odin/ file(s); if using external PR review bots, exclude .odin/**`,
			[GREPTILE_DETAIL, CODERABBIT_DETAIL],
		);
	}
	const missing = present
		.filter(({ spec, text }) => !spec.excludesOdin(text))
		.map(({ spec }) => spec);
	if (missing.length === 0 && unreadable.length === 0) {
		return check(
			"odin_ignore",
			"ok",
			`${trackedCount} tracked .odin/ file(s); PR review bot configs exclude .odin/`,
		);
	}
	const warnings: string[] = [];
	if (missing.length > 0) {
		warnings.push(
			`${missing.map((spec) => spec.path).join(", ")} do not exclude .odin/**`,
		);
	}
	if (unreadable.length > 0) {
		warnings.push(
			`unable to inspect ${unreadable.map((u) => `${u.spec.path} (${u.code})`).join(", ")}`,
		);
	}
	const details = [
		...unreadable.map((u) => `${u.spec.path}: unable to inspect (${u.code})`),
		...new Set([
			...missing.map((spec) => spec.detail),
			...unreadable.map((u) => u.spec.detail),
		]),
	];
	return check(
		"odin_ignore",
		"ok",
		`${trackedCount} tracked .odin/ file(s); warning: ${warnings.join("; ")}`,
		details,
	);
};
