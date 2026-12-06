// doctor-checks.ts — the checks of `odin doctor` (doctor.ts), each one ok, problem or
// unknown. Unknown is never ok: a check that cannot tell says so. Each check reads what
// its owning module reads, through that module: the config through odin-config.mjs,
// the lane limits through lane.mjs (runners: doctor-runners.ts; Python:
// doctor-python.ts). Nothing here writes or runs anything but git's read-only calls.
//
// node, git, longpaths, autocrlf and guidance are pure judges of facts the caller
// gathers (so a Windows-only or a missing-git case is testable anywhere); config and
// lanes read the repository at `root`.

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadLaneThresholds } from "../skills/_shared/lane.mjs";
import {
	MIN_NODE_MAJOR,
	meetsNodeFloor,
} from "../skills/_shared/node-floor.mjs";
import {
	CONFIG_PATH,
	DEFAULT_MATURITY,
	loadOdinConfig,
	type OdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import {
	LANE_CONFIG_FILE,
	LANE_CONFIG_FILES,
} from "../skills/_shared/source-vocab.mjs";
import { type GitRun, gitProblem } from "./git.ts";
import {
	countStates,
	type GuidanceFile,
	type GuidanceReport,
	NOT_TRACKED,
} from "./guidance-staleness.ts";

export const CHECK_IDS = [
	"node",
	"git",
	"longpaths",
	"autocrlf",
	"runners",
	"config",
	"python",
	"lanes",
	"guidance",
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
	if (!top.ok)
		return check("git", "problem", `not a git repository: ${gitProblem(top)}`);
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
	const parsed: unknown = JSON.parse(text);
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

/** The config file's text, or undefined when there is none. */
const configText = (path: string): string | undefined => {
	try {
		return readFileSync(path, "utf-8");
	} catch (error) {
		if (codeOf(error) === "ENOENT") return undefined;
		throw error;
	}
};

/** The repository's `.odin/config.json`, checked by odin-config.mjs's own loader, which
    throws on a file that is there but cannot be read (a dangling link): invalid, never
    zero-config. Once the loader has passed, no file means absent. */
export const readConfig = (root: string): ConfigRead => {
	try {
		const config = loadOdinConfig(root);
		const text = configText(join(root, CONFIG_PATH));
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

/** The config as doctor reports it, and its DB stats part read in `env`. Never
    execute anything from the config: today it holds no commands (odin-config.mjs
    only lets it pick a known runner), and if a later key adds one, doctor only
    prints it verbatim, here, as written. */
export const configCheck = (
	read: ConfigRead,
	env: NodeJS.ProcessEnv,
): Check => {
	if (read.kind === "invalid") return check("config", "problem", read.message);
	const facts = factsOf(read);
	const parts = [
		facts.what,
		dbStatsPart(facts.statsEnv, env),
		`maturity: ${facts.maturity} (config)`,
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
