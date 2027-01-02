// Types of odin-config.mjs, for the TypeScript sources and tests (allowJs is off).

import type { RunnerName } from "./runners.d.mts";

/** One `.odin/config.json` "runners" entry, checked; `root` is `""` for ".". */
export type RunnerEntry = {
	readonly match: string;
	readonly runner: RunnerName;
	readonly root: string;
};

/** One `.odin/config.json` "secrets.allow" entry, checked; `reason` trimmed. */
export type SecretAllowEntry = {
	readonly path: string;
	readonly rule_id: string;
	readonly reason: string;
};

/** One `.odin/config.json` "secrets.read_allow" entry, checked; `reason` trimmed. */
export type SecretReadAllowEntry = {
	readonly path: string;
	readonly reason: string;
};

export type OdinConfig = {
	readonly version: 1;
	readonly runners: readonly RunnerEntry[];
	readonly secrets: {
		readonly allow: readonly SecretAllowEntry[];
		readonly read_allow: readonly SecretReadAllowEntry[];
	};
	readonly seam_fit: SeamFitThresholds;
	readonly review: { readonly cross: CrossConfig | null };
	/** `reprove.shadow`: still read, changes nothing (odin-config.mjs). */
	readonly reprove: { readonly shadow: "two-sided" | null };
	readonly guidance: GuidanceConfig;
	readonly architecture: ArchitectureConfig;
	readonly facts: FactsConfig;
	readonly run: RunConfig;
	readonly night: NightConfig;
	readonly ratchets: readonly RatchetEntry[];
	readonly maturity: Maturity;
	readonly suite: SuiteConfig;
	readonly mutation: MutationConfig;
	readonly models: ModelsConfig;
	readonly test_groups: readonly TestGroup[];
};

/** One `.odin/config.json` "test_groups" entry, checked: `paths` globs from the repository
    root, `root` the folder its command runs from ("." for the root). */
export type TestGroup = {
	readonly name: string;
	readonly command: readonly string[];
	readonly paths: readonly string[];
	readonly root: string;
};

/** A model Claude Code's Agent tool takes. */
export type AgentModel = "sonnet" | "opus" | "haiku" | "fable";
export declare const AGENT_MODELS: readonly AgentModel[];

/** `.odin/config.json` "models": the model an agent is started with, by role; null for the
    agent file's own. */
export type ModelsConfig = { readonly mechanism_scout: AgentModel | null };

/** `.odin/config.json` "mutation": the mutation test command's words, its file
    placeholders as written (mutation-words.mjs); null when not configured. */
export type MutationConfig = {
	readonly command: readonly string[] | null;
};

/** `.odin/config.json` "suite": the full test suite's words, null when not configured. */
export type SuiteConfig = {
	readonly command: readonly string[] | null;
};

/** `.odin/config.json` "maturity": standard when left out. */
export type Maturity = "prototype" | "standard" | "production";
export declare const MATURITY_LEVELS: readonly Maturity[];
export declare const DEFAULT_MATURITY: "standard";

export type RatchetDirection = "down";

/** One `.odin/config.json` "ratchets" pattern entry, checked: `pattern` a literal
    text or `re:<regex>`, `paths` globs from the repository root. */
export type PatternRatchetEntry = {
	readonly id: string;
	readonly pattern: string;
	readonly paths: readonly string[];
	readonly direction: RatchetDirection;
};

/** One `.odin/config.json` "ratchets" rule entry, checked: `rule` an ast-grep rule
    file under `.odin/rules/`, `paths` globs from the repository root (`["**"]` when
    left out). */
export type RuleRatchetEntry = {
	readonly id: string;
	readonly rule: string;
	readonly paths: readonly string[];
	readonly direction: RatchetDirection;
};

/** One `.odin/config.json` "ratchets" entry: a pattern or a rule entry. */
export type RatchetEntry = PatternRatchetEntry | RuleRatchetEntry;

/** `.odin/config.json` "architecture": opt-in extras of architectural-review. */
export type ArchitectureConfig = {
	/** The name (never the value) of the environment variable holding the Postgres
	    connection URL; null when not configured. */
	readonly postgres_stats_env: string | null;
};

/** `.odin/config.json` "facts": `shadow` runs the text scanner beside the Python facts
    adapter, which decides; false when left out. `python` is the adapter's interpreter, a
    path from the repository root; looked up when left out. JS/TS tests are decided by the
    ast-grep `astGrep` names, or the one on PATH. */
export type FactsConfig = {
	readonly shadow: boolean;
	readonly python?: string;
	readonly astGrep?: string;
};

/** `.odin/config.json` "run": how many features `odin run` moves at once, and how that
    falls near Claude's weekly usage limit: from `from` percent on, `max_features`. */
export type RunConfig = {
	readonly max_features: number;
	readonly weekly_limit: {
		readonly steps: readonly {
			readonly from: number;
			readonly max_features: number;
		}[];
		readonly ignore_if_reset_within_hours: number;
	};
};

/** `.odin/config.json` "night": the time of the day from which Claude offers the night
    (`23:00`), or null for no offer; and how many slices it builds beyond what the developer
    approved, one on the other. */
export type NightConfig = {
	readonly offer_from: string | null;
	readonly max_trials: number;
	/** From which share of the week's Claude usage a night starts nothing new; null never. */
	readonly stop_at_week_percent: number | null;
	/** How long an `odin queue` of the night may run (minutes). */
	readonly command_minutes: number;
};

export type GuidanceMode = "inline" | "shadow";

/** `.odin/config.json` "guidance", each key at its default when left out. */
export type GuidanceConfig = {
	readonly mode: GuidanceMode;
	readonly stale_after: number;
	readonly root_stale_after: number;
};

export type CrossDriverChoice = "auto" | "agy";
export type CrossEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** `.odin/config.json` "review.cross": the headless model `odin cross run` asks. */
export type CrossConfig = {
	readonly driver: CrossDriverChoice;
	readonly model?: string;
	readonly effort?: CrossEffort;
};

export declare const CROSS_DRIVERS: readonly CrossDriverChoice[];
export declare const CROSS_EFFORTS: readonly CrossEffort[];
export declare const RUNNER_NAMES: readonly RunnerName[];
export declare const GUIDANCE_MODES: readonly GuidanceMode[];

// The keys each part of the file may hold, in the order the parser checks them.
/** The top level, `$schema` first. */
export declare const TOP_KEYS: readonly string[];
/** One `runners` entry. */
export declare const ENTRY_KEYS: readonly string[];
export declare const SECRETS_KEYS: readonly string[];
/** One `secrets.allow` entry. */
export declare const ALLOW_KEYS: readonly string[];
/** One `secrets.read_allow` entry. */
export declare const READ_ALLOW_KEYS: readonly string[];
export declare const SEAM_FIT_KEYS: readonly (keyof SeamFitThresholds)[];
export declare const REVIEW_KEYS: readonly string[];
export declare const REPROVE_KEYS: readonly string[];
export declare const REPROVE_SHADOWS: readonly string[];
export declare const CROSS_KEYS: readonly (keyof CrossConfig)[];
export declare const GUIDANCE_KEYS: readonly (keyof GuidanceConfig)[];
export declare const ARCHITECTURE_KEYS: readonly (keyof ArchitectureConfig)[];
export declare const SUITE_KEYS: readonly (keyof SuiteConfig)[];
export declare const MUTATION_KEYS: readonly (keyof MutationConfig)[];
export declare const MODELS_KEYS: readonly (keyof ModelsConfig)[];
export declare const TEST_GROUP_KEYS: readonly (keyof TestGroup)[];
export declare const FACTS_KEYS: readonly (keyof FactsConfig)[];
export declare const RUN_KEYS: readonly (keyof RunConfig)[];
export declare const NIGHT_KEYS: readonly (keyof NightConfig)[];
export declare const WEEKLY_KEYS: readonly (keyof RunConfig["weekly_limit"])[];
export declare const WEEKLY_STEP_KEYS: readonly (keyof RunConfig["weekly_limit"]["steps"][number])[];
/** One `ratchets` pattern entry. */
export declare const RATCHET_KEYS: readonly (keyof PatternRatchetEntry)[];
/** One `ratchets` rule entry. */
export declare const RULE_RATCHET_KEYS: readonly (keyof RuleRatchetEntry)[];
export declare const RATCHET_DIRECTIONS: readonly RatchetDirection[];

/** `.odin/config.json` "seam_fit": each threshold checked as `count > max`. */
export type SeamFitThresholds = {
	readonly max_areas: number;
	readonly max_modules: number;
	readonly max_layers: number;
};

export declare const CONFIG_PATH: ".odin/config.json";

/** A config file that cannot be used; its message names the file and the problem. */
export declare class OdinConfigError extends Error {
	/** The problem, without the `.odin/config.json: ` prefix. */
	readonly problem: string;
}

/** The config's text as JSON, unchecked; one leading byte order mark is skipped. Text
    that is not JSON throws an OdinConfigError. */
export declare const parseConfigJson: (text: string) => unknown;
export declare const parseOdinConfig: (text: string) => OdinConfig;
/** The config file that counts for the work tree at `root`: its own, else the main
    checkout's (`main` names it, null for its own); `text` undefined when there is none. A
    read failure or a dangling link on the way to it throws an OdinConfigError. */
export declare const findOdinConfig: (root: string) => {
	readonly text: string | undefined;
	readonly main: string | null;
};
export declare const loadOdinConfig: (root: string) => OdinConfig;
/** The line that says the config is the main checkout's, in a list; empty when not. */
export declare const sharedNote: (root: string) => readonly string[];
/** The main checkout whose config turns `review.cross` on for itself only, when that config
    counts at `root` for the rest; else null. */
export declare const crossOnlyIn: (root: string) => string | null;
export declare const matchesGlob: (match: string, path: string) => boolean;
/** True for a glob from the repository root: `/`-separated, never climbing out, with
    `*`, `**` and `?` only. */
export declare const isGlob: (match: unknown) => boolean;
/** True when `path` is `/`-separated, from the repository root, and never climbs out
    of it (no `..`, no absolute or drive path, no backslash). */
export declare const isRootRelative: (path: string) => boolean;
/** True for `.` (the root) or a root-relative folder path. */
export declare const isFolder: (root: unknown) => root is string;
/** True for a ratchet id: letters, digits, ., _ and -, at most 64, led by a letter or
    digit. */
export declare const isRatchetId: (value: unknown) => value is string;
/** True when a `secrets.allow` entry accepts a `ruleId` finding in `path`; an unchecked
    id is never allowed. Shared by `odin scan` and the `odin cross` pre-send gate. */
export declare const allowsFinding: (
	allow: readonly SecretAllowEntry[],
	path: string,
	ruleId: string,
) => boolean;
