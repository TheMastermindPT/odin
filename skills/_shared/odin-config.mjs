// odin-config.mjs — the one strict reader of the optional `.odin/config.json` at the
// repository root. A missing file means the zero-config defaults; a link to a missing
// file, or a `.odin` folder link to a missing folder, is not missing. Anything else that is wrong (text that is not JSON, a `version`
// other than 1, an unknown key, a bad entry) is an OdinConfigError naming the problem; it
// is never skipped, since a gate that ignored the file would run what the developer said
// not to (degrade-distinguishes-broken).
// Later waves add their keys here. An optional top-level `"$schema"` text (an editor's
// pointer to the file's JSON Schema) is allowed and never read.
//
//   { "version": 1,
//     "runners": [ { "match": "web/tests/e2e/**", "runner": "playwright", "root": "web" } ] }
//
// `runners` overrides runner detection (runners.mjs): the first entry whose `match` (a
// glob from the repository root: `*`, `**` and `?` only) matches a test file names its
// runner (vitest, playwright, pytest or jest) and the folder it runs from (`root`, "." for the
// repository root). The config only chooses among the known runners: it holds no
// command, and an unknown entry key is an error like an unknown top-level key.
//
// `secrets.allow` lists the `odin scan` findings a developer accepted, each
// `{ path, rule_id, reason }`: `path` a glob as above, `rule_id` a built-in rule
// (secret-rules.mjs; unreadable and too-large can never be allowed) and `reason` a
// non-empty text. A secret may have been pasted into this part of the file, so its
// errors never quote a value or a key, and no JSON error quotes the text.
//
// `secrets.read_allow` lists the secret files a developer lets Claude read past the
// secret-read guard (hooks/guard-secret-reads.mjs), each `{ path, reason }`: `path` a
// glob as above, matched only against a path inside the repository, and `reason` a
// non-empty text. Its errors never quote a value either.
//
// `seam_fit` holds the spread thresholds `odin seam-fit` asks "Slice 0: prep refactor?"
// at: `{ max_areas, max_modules, max_layers }`, each an optional non-negative integer
// (defaults 3, 6, 2), each check `count > max`. Co-change ripple has no threshold: it
// is advisory and never trips.
//
// `review.cross` turns on the headless model of `odin cross run`: `{ driver, model?,
// effort? }`, `driver` `auto` or `agy`, `effort` one of low, medium, high, xhigh, max.
// Left out, cross-model review is off (`review.cross` null).
//
// `reprove.shadow: "two-sided"` once turned on a second judgement that is now part of every
// red proof (src/green-half.ts). It is still read, so an older config is no error, and it
// changes nothing: `odin doctor` says so.
//
// `guidance` holds `{ mode?, stale_after?, root_stale_after? }`: `mode` inline or shadow
// (default inline), each threshold an integer of 1 or more (defaults 20 and 5); a
// guidance file is stale past its threshold (src/guidance-staleness.ts).
//
// `architecture` holds `{ postgres_stats_env? }`: the name (never the value) of the
// environment variable holding the Postgres URL of architectural-review's DB runtime
// evidence; null (not configured) when left out.
//
// `facts` holds `{ shadow?, python?, astGrep? }`: `shadow` true runs the text scanner
// beside the parsers that decide, Python's `ast` and, for JS/TS tests, ast-grep, and
// logs where they disagree (facts/shadow.mjs); false when left out. `python` is the
// interpreter that reads Python and `astGrep` the ast-grep (each a path from the repository
// root), before any it would look for (facts/python-find.mjs, facts/ast-grep-find.mjs);
// looked up when left out.
//
// `run` holds `{ max_features?, weekly_limit? }`. `max_features`: how many features
// `odin run` moves at once in this repository, 1 to 4 (src/run-limit.ts); 2 when left out.
// `odin map plan` reads it too. `weekly_limit`: `{ steps?, ignore_if_reset_within_hours? }`,
// how that number falls near Claude's weekly usage limit (src/run-week.ts). A step
// `{ from, max_features }` counts from that percent of the week on; 0 starts nothing new.
//
// `night` holds `{ offer_from?, max_trials? }`: the time of the day, like "23:00", from
// which Claude offers the night with the developer's next message (hooks/offer-night.mjs);
// null, no offer, when left out; and how many trials a night builds (3 when left out).
//
// `ratchets` lists the counts `odin ratchet` keeps from rising, each `{ id, pattern,
// paths, direction? }` or `{ id, rule, paths?, direction? }` (see ratchetOf below);
// empty when left out. At most 15 entries name a rule.
//
// `maturity` is prototype, standard (the default) or production (see maturityOf below).
//
// `suite` holds `{ command? }`: the project's full test suite as a list of words, like
// `["pnpm", "test"]`. Only an `odin queue` run of exactly these words, from the
// repository root, is a full-suite run (suite-runs.mjs). Null when left out: no run is.
//
// `mutation` holds `{ command? }`: the project's mutation test command as a list of words,
// like `["stryker", "run", "--mutate", "{files:,}"]`, which `odin queue --mutation <base>`
// runs with the changed files where its placeholders name them (mutation-words.mjs). Null
// when left out.
//
// `models` holds `{ mechanism_scout? }`: the model the scout is started with, one the Agent
// tool takes (AGENT_MODELS), in place of its agent file's own. `odin packet --mode scout`
// and `odin config model` print it. Null when left out: the agent's own.
//
// `test_groups` lists groups of tests and the files they depend on, each `{ name, command,
// paths, root? }`: `command` a list of words, `paths` globs from the repository root, `root`
// the folder the command runs from, "." when left out. `odin suite-proof` says which of them
// still hold (src/test-groups.ts). Empty when left out.
//
// No command here runs in a shell. One that needs it (`&&`, `>`) is read like any other
// here, so that it stops no reader of another key: what runs, proves or shows a command
// refuses it (shell-need.mjs commandProblem).
//
// Which file counts in a linked worktree (findOdinConfig, the one rule of every reader):
// its own, whole, when it is there; else the main checkout's, where a gitignored config
// (the solo profile) lives; else none, the defaults. The two are never merged. A config
// there that cannot be used is an error as one here is, and so is a `.git` file that does
// not say where the main checkout is. Every `odin` call that read the main checkout's says so
// (checkout-notes.mjs). Two things never come from there: `review.cross`, consent to send
// code to another model, and leave to raise a ratchet baseline (src/ratchet.ts).
// A check that reads the config at a commit (src/policy-at.ts) asks git, never this rule.
//
// Importable: CONFIG_PATH, CROSS_DRIVERS, CROSS_EFFORTS, OdinConfigError, parseOdinConfig,
// parseConfigJson, findOdinConfig, loadOdinConfig, sharedNote, configFileOf, crossOnlyIn,
// matchesGlob, isGlob, isRootRelative, isFolder, isRatchetId, allowsFinding, and the
// vocabularies src/config-schema.ts builds the config's JSON
// Schema from: RUNNER_NAMES, GUIDANCE_MODES, RATCHET_DIRECTIONS, MATURITY_LEVELS,
// AGENT_MODELS and every *_KEYS list.

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { noteCheckout } from "./checkout-notes.mjs";
import { nearestWithin } from "./edit-distance.mjs";
import { mainCheckoutOf } from "./main-checkout.mjs";
import { placeholderProblem } from "./mutation-words.mjs";
import { isClockTime } from "./night-times.mjs";
import { realPosix } from "./real-path.mjs";
import { SECRET_RULE_IDS, UNCHECKED_RULE_IDS } from "./secret-rules.mjs";
export const CONFIG_PATH = ".odin/config.json";

export const RUNNER_NAMES = ["vitest", "playwright", "pytest", "jest"];
// An editor's pointer to the config's JSON Schema: a text, allowed only at the top level
// and never read.
const SCHEMA_KEY = "$schema";
export const TOP_KEYS = [
	SCHEMA_KEY,
	"version",
	"runners",
	"secrets",
	"seam_fit",
	"review",
	"reprove",
	"guidance",
	"architecture",
	"facts",
	"run",
	"night",
	"ratchets",
	"maturity",
	"suite",
	"mutation",
	"models",
	"test_groups",
];
export const ENTRY_KEYS = ["match", "runner", "root"];

/** A config file that cannot be used; its message names the file and the problem. */
export class OdinConfigError extends Error {
	name = "OdinConfigError";
	constructor(problem) {
		super(`${CONFIG_PATH}: ${problem}`);
		this.problem = problem;
	}
}

const isObject = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// The fixed example each kind of entry's error ends with: never built from the input.
const RUNNER_EXAMPLE =
	' — example: {"match":"e2e/**","runner":"playwright","root":"."}';
const ALLOW_EXAMPLE =
	' — example: {"path":"tests/fixtures/key.pem","rule_id":"private-key","reason":"<why this is safe>"}';
const READ_ALLOW_EXAMPLE =
	' — example: {"path":".env","reason":"<why reading it is safe>"}';

/** `check` (one entry's checker) with `example` appended to any error it throws. */
const withExample = (check, example) => (entry, i) => {
	try {
		return check(entry, i);
	} catch (error) {
		if (!(error instanceof OdinConfigError)) throw error;
		throw new OdinConfigError(`${error.problem}${example}`);
	}
};

// A hint names the one known key within 2 edits of a typed key; a key longer than 64
// characters is never compared (it may be a pasted secret, and it is no typo).
const HINT_BOUND = { maxDistance: 2, maxLength: 64 };

/** The known key nearest `key` (edit-distance.mjs nearestWithin), or undefined. */
const nearestKey = (key, known) => nearestWithin(key, known, HINT_BOUND);

/** The error of an unknown key outside `secrets`, which may quote it. */
const unknownKey = (where, key, known) => {
	const near = nearestKey(key, known);
	const tail =
		near === undefined
			? ": it may need a newer Odin"
			: `; did you mean ${JSON.stringify(near)}?`;
	return new OdinConfigError(
		`${where}unknown key ${JSON.stringify(key)}${tail}`,
	);
};

/** The error of an unknown key inside `secrets`, which never quotes it: a secret may
    have been pasted there. `only` lists the known keys for when none is near. */
const unknownSecretKey = (where, entry, known, only) => {
	const key = Object.keys(entry).find((k) => !known.includes(k));
	const near = key === undefined ? undefined : nearestKey(key, known);
	return new OdinConfigError(
		near === undefined
			? `${where}: unknown key (only ${only} are known)`
			: `${where}: unknown key; did you mean ${JSON.stringify(near)}?`,
	);
};

/** True when `path` is `/`-separated, from the root, and never climbs out of it. */
const NOT_ROOT_RELATIVE = /^$|^\/|\/$|\/\/|^[A-Za-z]:|\\|(?:^|\/)\.\.(?:\/|$)/;
export const isRootRelative = (path) => !NOT_ROOT_RELATIVE.test(path);

export const isGlob = (match) =>
	typeof match === "string" && isRootRelative(match) && !/[[\]{}!]/.test(match);

export const isFolder = (root) =>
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
	if (extra !== undefined) throw unknownKey(`${at}: `, extra, ENTRY_KEYS);
	const bad = FIELDS.find(([key, ok]) => !ok(entry[key]));
	if (bad) {
		const [key, , needs] = bad;
		throw new OdinConfigError(`${at}.${key} ${needs(entry[key])}`);
	}
	const { match, runner, root } = entry;
	return { match, runner, root: root === "." ? "" : root };
};

// Each allow entry field, in the order it is checked: its test and what it must be
// (never what it is: the value may be a secret).
export const ALLOW_KEYS = ["path", "rule_id", "reason"];
const ALLOW_FIELDS = [
	[
		"path",
		isGlob,
		"must be a glob from the repository root (*, ** and ? only)",
	],
	[
		"rule_id",
		(value) => SECRET_RULE_IDS.includes(value),
		"must be a built-in rule that can be allowed (unreadable and too-large never can)",
	],
	[
		"reason",
		(value) => typeof value === "string" && value.trim() !== "",
		"must be a non-empty text",
	],
];

/** One allow entry, checked: `{ path, rule_id, reason }` with `reason` trimmed. */
const allowEntryOf = (entry, i) => {
	const at = `secrets.allow[${i}]`;
	if (!isObject(entry)) throw new OdinConfigError(`${at} must be an object`);
	if (Object.keys(entry).some((key) => !ALLOW_KEYS.includes(key)))
		throw unknownSecretKey(at, entry, ALLOW_KEYS, "path, rule_id and reason");
	const bad = ALLOW_FIELDS.find(([key, ok]) => !ok(entry[key]));
	if (bad) throw new OdinConfigError(`${at}.${bad[0]} ${bad[2]}`);
	return {
		path: entry.path,
		rule_id: entry.rule_id,
		reason: entry.reason.trim(),
	};
};

// A read_allow entry: `{ path, reason }`, checked like an allow entry without a rule.
export const READ_ALLOW_KEYS = ["path", "reason"];
const READ_ALLOW_FIELDS = ALLOW_FIELDS.filter(([key]) => key !== "rule_id");

/** One read_allow entry, checked: `{ path, reason }` with `reason` trimmed. */
const readAllowEntryOf = (entry, i) => {
	const at = `secrets.read_allow[${i}]`;
	if (!isObject(entry)) throw new OdinConfigError(`${at} must be an object`);
	if (Object.keys(entry).some((key) => !READ_ALLOW_KEYS.includes(key)))
		throw unknownSecretKey(at, entry, READ_ALLOW_KEYS, "path and reason");
	const bad = READ_ALLOW_FIELDS.find(([key, ok]) => !ok(entry[key]));
	if (bad) throw new OdinConfigError(`${at}.${bad[0]} ${bad[2]}`);
	return { path: entry.path, reason: entry.reason.trim() };
};

export const SECRETS_KEYS = ["allow", "read_allow"];

/** The list `secrets[key]`, each entry checked by `entryOf`; empty when left out. */
const listOf = (secrets, key, entryOf) => {
	const list = secrets[key] ?? [];
	if (!Array.isArray(list))
		throw new OdinConfigError(`secrets.${key} must be a list`);
	return list.map(entryOf);
};

/** The checked `secrets` section: `{ allow, read_allow }`, each empty when left out. */
const secretsOf = (secrets) => {
	if (!isObject(secrets))
		throw new OdinConfigError("secrets must be an object");
	if (Object.keys(secrets).some((key) => !SECRETS_KEYS.includes(key)))
		throw unknownSecretKey(
			"secrets",
			secrets,
			SECRETS_KEYS,
			"allow and read_allow",
		);
	return {
		allow: listOf(secrets, "allow", withExample(allowEntryOf, ALLOW_EXAMPLE)),
		read_allow: listOf(
			secrets,
			"read_allow",
			withExample(readAllowEntryOf, READ_ALLOW_EXAMPLE),
		),
	};
};

// `seam_fit`: the spread thresholds `odin seam-fit` asks at (each `count > max`), every
// key optional with its default.
const SEAM_FIT_DEFAULTS = {
	max_areas: 3,
	max_modules: 6,
	max_layers: 2,
};
export const SEAM_FIT_KEYS = Object.keys(SEAM_FIT_DEFAULTS);
const SEAM_FIT_EXAMPLE = ` — example: ${JSON.stringify(SEAM_FIT_DEFAULTS)}`;

/** The checked `seam_fit` section, each threshold left out at its default. */
const seamFitOf = (section) => {
	if (!isObject(section))
		throw new OdinConfigError("seam_fit must be an object");
	const extra = Object.keys(section).find(
		(key) => !SEAM_FIT_KEYS.includes(key),
	);
	if (extra !== undefined) throw unknownKey("seam_fit: ", extra, SEAM_FIT_KEYS);
	const bad = SEAM_FIT_KEYS.find(
		(key) =>
			key in section && !(Number.isInteger(section[key]) && section[key] >= 0),
	);
	if (bad !== undefined)
		throw new OdinConfigError(
			`seam_fit.${bad} must be a non-negative integer, got ${JSON.stringify(section[bad])}`,
		);
	return { ...SEAM_FIT_DEFAULTS, ...section };
};

// `review.cross`: the headless model `odin cross run` asks (src/cross.ts). Left out,
// cross-model review is off. `driver` names one in the driver registry
// (src/cross-drivers.ts) or `auto`; `model` and `effort` are passed to it when given.
export const CROSS_DRIVERS = ["auto", "agy"];
export const CROSS_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const REVIEW_KEYS = ["cross"];
export const CROSS_KEYS = ["driver", "model", "effort"];
const REVIEW_EXAMPLE = ` — example: ${JSON.stringify({ cross: { driver: "auto", model: "<model>", effort: "high" } })}`;

const CROSS_FIELDS = [
	[
		"driver",
		(value) => CROSS_DRIVERS.includes(value),
		(value) =>
			`must be one of ${CROSS_DRIVERS.join(", ")}, got ${JSON.stringify(value)}`,
	],
	[
		"model",
		(value) =>
			value === undefined || (typeof value === "string" && value.trim() !== ""),
		() => "must be a non-empty text",
	],
	[
		"effort",
		(value) => value === undefined || CROSS_EFFORTS.includes(value),
		(value) =>
			`must be one of ${CROSS_EFFORTS.join(", ")}, got ${JSON.stringify(value)}`,
	],
];

/** The checked `review.cross`: `{ driver, model?, effort? }`. */
const crossOf = (cross) => {
	if (!isObject(cross))
		throw new OdinConfigError("review.cross must be an object");
	const extra = Object.keys(cross).find((key) => !CROSS_KEYS.includes(key));
	if (extra !== undefined)
		throw unknownKey("review.cross: ", extra, CROSS_KEYS);
	const bad = CROSS_FIELDS.find(([key, ok]) => !ok(cross[key]));
	if (bad) {
		const [key, , needs] = bad;
		throw new OdinConfigError(`review.cross.${key} ${needs(cross[key])}`);
	}
	return { ...cross };
};

/** The checked `review` section: `{ cross }`, cross null (off) when left out. */
const reviewOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("review must be an object");
	const extra = Object.keys(section).find((key) => !REVIEW_KEYS.includes(key));
	if (extra !== undefined) throw unknownKey("review: ", extra, REVIEW_KEYS);
	return {
		cross: section.cross === undefined ? null : crossOf(section.cross),
	};
};

// `reprove.shadow`: kept for older configs (see the header); any value but `two-sided` is
// an error, as it was.
export const REPROVE_KEYS = ["shadow"];
export const REPROVE_SHADOWS = ["two-sided"];
const REPROVE_EXAMPLE = ` — example: ${JSON.stringify({ shadow: "two-sided" })}`;

/** The checked `reprove` section: `{ shadow }`, shadow null when left out. */
const reproveOf = (section) => {
	if (!isObject(section))
		throw new OdinConfigError("reprove must be an object");
	const extra = Object.keys(section).find((key) => !REPROVE_KEYS.includes(key));
	if (extra !== undefined) throw unknownKey("reprove: ", extra, REPROVE_KEYS);
	const { shadow } = section;
	if (shadow === undefined) return { shadow: null };
	if (!REPROVE_SHADOWS.includes(shadow))
		throw new OdinConfigError(
			`reprove.shadow must be ${REPROVE_SHADOWS.join(", ")}, got ${JSON.stringify(shadow)}`,
		);
	return { shadow };
};

// `guidance`: how guidance files are written (`mode`) and when one reads as stale
// (src/guidance-staleness.ts): more than `stale_after` commits to its folder since it
// last changed, `root_stale_after` for the root. Every key optional with its default.
export const GUIDANCE_MODES = ["inline", "shadow"];
const GUIDANCE_DEFAULTS = {
	mode: "inline",
	stale_after: 20,
	root_stale_after: 5,
};
export const GUIDANCE_KEYS = Object.keys(GUIDANCE_DEFAULTS);
const GUIDANCE_EXAMPLE = ` — example: ${JSON.stringify(GUIDANCE_DEFAULTS)}`;
const isThreshold = (value) => Number.isInteger(value) && value >= 1;

const GUIDANCE_FIELDS = [
	[
		"mode",
		(value) => GUIDANCE_MODES.includes(value),
		(value) =>
			`must be one of ${GUIDANCE_MODES.join(", ")}, got ${JSON.stringify(value)}`,
	],
	...["stale_after", "root_stale_after"].map((key) => [
		key,
		isThreshold,
		(value) => `must be an integer of 1 or more, got ${JSON.stringify(value)}`,
	]),
];

/** Throws on the first key of `section` that is not in `known`. */
const rejectUnknownKey = (where, section, known) => {
	const extra = Object.keys(section).find((key) => !known.includes(key));
	if (extra !== undefined) throw unknownKey(`${where}: `, extra, known);
};

/** Throws on the first given field of `section` whose check fails. */
const rejectBadField = (where, section, fields) => {
	const bad = fields.find(([key, ok]) => key in section && !ok(section[key]));
	if (bad === undefined) return;
	const [key, , needs] = bad;
	throw new OdinConfigError(`${where}.${key} ${needs(section[key])}`);
};

/** The checked `guidance` section, each key left out at its default. */
const guidanceOf = (section) => {
	if (!isObject(section))
		throw new OdinConfigError("guidance must be an object");
	rejectUnknownKey("guidance", section, GUIDANCE_KEYS);
	rejectBadField("guidance", section, GUIDANCE_FIELDS);
	return { ...GUIDANCE_DEFAULTS, ...section };
};

// `architecture`: opt-in extras of /odin:architectural-review. `postgres_stats_env` is the
// NAME of the environment variable that holds a Postgres connection URL (the Step 3.2 DB
// runtime evidence). The name rule keeps a URL out of the file, and its error never
// quotes the value, which may be one. Left out, it is null (not configured).
const ARCHITECTURE_DEFAULTS = { postgres_stats_env: null };
export const ARCHITECTURE_KEYS = Object.keys(ARCHITECTURE_DEFAULTS);
const ARCHITECTURE_EXAMPLE = ` — example: ${JSON.stringify({ postgres_stats_env: "DATABASE_URL" })}`;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

const ARCHITECTURE_FIELDS = [
	[
		"postgres_stats_env",
		(value) => typeof value === "string" && ENV_NAME.test(value),
		() =>
			"must be the name of an environment variable (capital letters, digits and _, like DATABASE_URL), never its value",
	],
];

/** The checked `architecture` section, each key left out at its default. */
const architectureOf = (section) => {
	if (!isObject(section))
		throw new OdinConfigError("architecture must be an object");
	rejectUnknownKey("architecture", section, ARCHITECTURE_KEYS);
	rejectBadField("architecture", section, ARCHITECTURE_FIELDS);
	return { ...ARCHITECTURE_DEFAULTS, ...section };
};

// `facts`: `shadow` true runs the text scanner beside the Python facts adapter, which
// decides (facts/shadow.mjs). Off when left out. `python`: the adapter's interpreter, a
// path from the repository root; looked up (facts/python-find.mjs) when left out. For
// JS/TS tests ast-grep decides, the one `astGrep` names the same way, outside the
// repository; looked up on PATH when left out (facts/ast-grep-find.mjs).
const FACTS_DEFAULTS = { shadow: false };
export const FACTS_KEYS = [...Object.keys(FACTS_DEFAULTS), "python", "astGrep"];
const FACTS_EXAMPLE = ` — example: ${JSON.stringify({ shadow: true })}`;

const FACTS_FIELDS = [
	[
		"shadow",
		(value) => typeof value === "boolean",
		(value) => `must be true or false, got ${JSON.stringify(value)}`,
	],
	[
		"python",
		(value) => typeof value === "string" && value.trim() !== "",
		(value) =>
			`must be a path to a Python interpreter, got ${JSON.stringify(value)}`,
	],
	[
		"astGrep",
		(value) => typeof value === "string" && value.trim() !== "",
		(value) =>
			`must be a path to an ast-grep binary, got ${JSON.stringify(value)}`,
	],
];

/** The checked `facts` section, each key left out at its default. */
const factsOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("facts must be an object");
	rejectUnknownKey("facts", section, FACTS_KEYS);
	rejectBadField("facts", section, FACTS_FIELDS);
	return { ...FACTS_DEFAULTS, ...section };
};

// `run.max_features`: how many features `odin run` moves at once (src/run-limit.ts).
// `run.weekly_limit`: fewer of them near Claude's weekly usage limit (src/run-week.ts).
const WEEKLY_DEFAULTS = {
	steps: [{ from: 90, max_features: 2 }],
	ignore_if_reset_within_hours: 12,
};
const RUN_DEFAULTS = { max_features: 2, weekly_limit: WEEKLY_DEFAULTS };
export const RUN_KEYS = Object.keys(RUN_DEFAULTS);
export const WEEKLY_KEYS = Object.keys(WEEKLY_DEFAULTS);
export const WEEKLY_STEP_KEYS = ["from", "max_features"];
const RUN_EXAMPLE = ` — example: ${JSON.stringify(RUN_DEFAULTS)}`;
const MOST_FEATURES = 4;
const HOURS_OF_WEEK = 168;

/** The rule of a field that is a whole number from `min` to `max` (see rejectBadField). */
const wholeNumber = (key, min, max) => [
	key,
	(value) => Number.isInteger(value) && value >= min && value <= max,
	(value) =>
		`must be a whole number from ${min} to ${max}, got ${JSON.stringify(value)}`,
];

const RUN_FIELDS = [wholeNumber("max_features", 1, MOST_FEATURES)];
const WEEKLY_FIELDS = [
	[
		"steps",
		Array.isArray,
		(value) => `must be a list, got ${JSON.stringify(value)}`,
	],
	wholeNumber("ignore_if_reset_within_hours", 0, HOURS_OF_WEEK),
];
const WEEKLY_STEP_FIELDS = [
	wholeNumber("from", 1, 100),
	wholeNumber("max_features", 0, MOST_FEATURES),
];

/** One checked step of `run.weekly_limit.steps`: both keys must be there. */
const weeklyStepOf = (step, i) => {
	const where = `run.weekly_limit.steps[${i}]`;
	if (!isObject(step)) throw new OdinConfigError(`${where} must be an object`);
	rejectUnknownKey(where, step, WEEKLY_STEP_KEYS);
	const given = { from: step.from, max_features: step.max_features };
	rejectBadField(where, given, WEEKLY_STEP_FIELDS);
	return given;
};

/** The checked `run.weekly_limit`, each key left out at its default. */
const weeklyOf = (section) => {
	const where = "run.weekly_limit";
	if (!isObject(section))
		throw new OdinConfigError(`${where} must be an object`);
	rejectUnknownKey(where, section, WEEKLY_KEYS);
	rejectBadField(where, section, WEEKLY_FIELDS);
	const weekly = { ...WEEKLY_DEFAULTS, ...section };
	return { ...weekly, steps: weekly.steps.map(weeklyStepOf) };
};

/** The checked `run` section, each key left out at its default. */
const runOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("run must be an object");
	rejectUnknownKey("run", section, RUN_KEYS);
	rejectBadField("run", section, RUN_FIELDS);
	const run = { ...RUN_DEFAULTS, ...section };
	return { ...run, weekly_limit: weeklyOf(run.weekly_limit) };
};

// `night.offer_from`: from when in the evening Claude may offer the night
// (hooks/offer-night.mjs); null, no offer, when left out.
// `night.max_trials`: how many slices a night builds beyond what the developer approved,
// one on the other (src/run-trial.ts); 0 builds none.
// `night.stop_at_week_percent`: from which share of Claude's weekly usage on a night starts
// nothing new (src/run-week-file.ts); null, none, when left out.
// `night.command_minutes`: how long a command that `odin queue` runs in the night may take
// when the call does not say (src/queue-limit.ts).
const NIGHT_DEFAULTS = {
	offer_from: null,
	max_trials: 3,
	stop_at_week_percent: null,
	command_minutes: 120,
};
export const NIGHT_KEYS = Object.keys(NIGHT_DEFAULTS);
const NIGHT_EXAMPLE = ` — example: ${JSON.stringify({ offer_from: "23:00", max_trials: 3 })}`;
const MOST_TRIALS = 9;

const NIGHT_FIELDS = [
	[
		"offer_from",
		isClockTime,
		(value) =>
			`must be a time from 00:00 to 23:59, got ${JSON.stringify(value)}`,
	],
	wholeNumber("max_trials", 0, MOST_TRIALS),
	wholeNumber("stop_at_week_percent", 1, 100),
	wholeNumber("command_minutes", 1, 720),
];

/** The checked `night` section, each key left out at its default. */
const nightOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("night must be an object");
	rejectUnknownKey("night", section, NIGHT_KEYS);
	rejectBadField("night", section, NIGHT_FIELDS);
	return { ...NIGHT_DEFAULTS, ...section };
};

// `ratchets`: numbers that may only get better (src/ratchet.ts). Each entry `{ id,
// pattern, paths, direction? }`: `id` a short name, unique; `pattern` a literal text or
// `re:<regex>`, counted with plain text search in the committed files `paths` (globs as
// above) match; `direction` only `down` (the default). A ratchet may count secret-like
// text, so no error quotes a pattern.
export const RATCHET_KEYS = ["id", "pattern", "paths", "direction"];
export const RATCHET_DIRECTIONS = ["down"];
const RATCHET_EXAMPLE = ` — example: ${JSON.stringify({ id: "todo-count", pattern: "TODO", paths: ["src/**"] })}`;
const RATCHET_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** True for a ratchet id: a short name (letters, digits, ., _ and -, at most 64,
    starting with a letter or digit). A lesson id and its graduated_to use it too. */
export const isRatchetId = (value) =>
	typeof value === "string" && RATCHET_ID.test(value);
const REGEX_PREFIX = "re:";

/** True when `source` compiles as a regular expression; it is never run here. */
const compiles = (source) => {
	try {
		new RegExp(source);
		return true;
	} catch {
		return false;
	}
};

const isPattern = (value) =>
	typeof value === "string" && value !== "" && value !== REGEX_PREFIX;

const RATCHET_FIELDS = [
	[
		"id",
		isRatchetId,
		() =>
			"must be a short name (letters, digits, ., _ and -, at most 64, starting with a letter or digit)",
	],
	["pattern", isPattern, () => "must be a non-empty text, or re:<regex>"],
	[
		"pattern",
		(value) =>
			!value.startsWith(REGEX_PREFIX) ||
			compiles(value.slice(REGEX_PREFIX.length)),
		() => "is not a valid regular expression",
	],
	[
		"paths",
		(value) => Array.isArray(value) && value.length > 0 && value.every(isGlob),
		() =>
			"must be a non-empty list of globs from the repository root (*, ** and ? only)",
	],
	[
		"direction",
		(value) => value === undefined || RATCHET_DIRECTIONS.includes(value),
		(value) =>
			`must be ${RATCHET_DIRECTIONS.join(" or ")}, got ${JSON.stringify(value)}`,
	],
];

/** Throws on the first field of `entry` whose check in `fields` fails. */
const rejectBadEntryField = (at, entry, fields) => {
	const bad = fields.find(([key, ok]) => !ok(entry[key]));
	if (bad) {
		const [key, , needs] = bad;
		throw new OdinConfigError(`${at}.${key} ${needs(entry[key])}`);
	}
};

/** One pattern ratchet entry, checked: `{ id, pattern, paths, direction }`. */
const patternRatchetOf = (entry, at) => {
	rejectUnknownKey(at, entry, RATCHET_KEYS);
	rejectBadEntryField(at, entry, RATCHET_FIELDS);
	const { id, pattern, paths } = entry;
	return { id, pattern, paths: [...paths], direction: "down" };
};

// A rule ratchet (Graduate-to-Rule): `{ id, rule, paths?, direction? }`, counted by one
// ast-grep rule file under `.odin/rules/` (src/ratchet-rules.ts). Its `paths` default to
// every file (`**`); the rule's language narrows them. At most MAX_RULE_RATCHETS, since
// every rule runs in one ast-grep pass.
export const RULE_RATCHET_KEYS = ["id", "rule", "paths", "direction"];
const MAX_RULE_RATCHETS = 15;
const RULE_EXAMPLE = `: example: ${JSON.stringify({ id: "no-eval", rule: ".odin/rules/no-eval.yml", paths: ["src/**"] })}`;
const RULE_DIR = ".odin/rules/";
const RULE_FILE = /\.ya?ml$/;

/** True for a root-relative `.yml`/`.yaml` path under `.odin/rules/`, outside its
    `tests/` folder (where the selftests live). */
const isRulePath = (value) =>
	typeof value === "string" &&
	isRootRelative(value) &&
	value.startsWith(RULE_DIR) &&
	!value.startsWith(`${RULE_DIR}tests/`) &&
	RULE_FILE.test(value);

const RULE_RATCHET_FIELDS = [
	RATCHET_FIELDS[0],
	[
		"rule",
		isRulePath,
		() =>
			"must be a .yml or .yaml file under .odin/rules/ (not under .odin/rules/tests/)",
	],
	...RATCHET_FIELDS.slice(3).map(([key, ok, needs]) =>
		key === "paths"
			? [key, (v) => v === undefined || ok(v), needs]
			: [key, ok, needs],
	),
];

/** One rule ratchet entry, checked: `{ id, rule, paths, direction }`, `paths` `["**"]`
    when left out. */
const ruleRatchetOf = (entry, at) => {
	rejectUnknownKey(at, entry, RULE_RATCHET_KEYS);
	rejectBadEntryField(at, entry, RULE_RATCHET_FIELDS);
	const { id, rule, paths = ["**"] } = entry;
	return { id, rule, paths: [...paths], direction: "down" };
};

/** One ratchet entry, checked: a pattern ratchet, or a rule ratchet when it names a
    `rule`. Each kind's error ends with its own example. */
const ratchetOf = (entry, i) => {
	const at = `ratchets[${i}]`;
	if (!isObject(entry))
		throw new OdinConfigError(`${at} must be an object${RATCHET_EXAMPLE}`);
	if (!("rule" in entry))
		return withExample(patternRatchetOf, RATCHET_EXAMPLE)(entry, at);
	if ("pattern" in entry)
		throw new OdinConfigError(
			`${at} has both pattern and rule; give one${RULE_EXAMPLE}`,
		);
	return withExample(ruleRatchetOf, RULE_EXAMPLE)(entry, at);
};

/** Throws when more than MAX_RULE_RATCHETS entries name a rule. */
const rejectTooManyRules = (ratchets) => {
	const rules = ratchets.filter((r) => "rule" in r).length;
	if (rules > MAX_RULE_RATCHETS)
		throw new OdinConfigError(
			`"ratchets" holds ${rules} rule entries; at most ${MAX_RULE_RATCHETS} are allowed`,
		);
};

/** Throws when an id repeats another, exactly or in all but case (a rule's temp copy
    and a case-folding file system would not tell them apart). */
const rejectRepeatedIds = (ratchets) => {
	ratchets.forEach(({ id }, i) => {
		const first = ratchets.findIndex((r) => r.id === id);
		if (first < i)
			throw new OdinConfigError(
				`ratchets[${i}].id ${JSON.stringify(id)} repeats ratchets[${first}].id${RATCHET_EXAMPLE}`,
			);
		const folded = ratchets.findIndex(
			(r) => r.id.toLowerCase() === id.toLowerCase(),
		);
		if (folded < i)
			throw new OdinConfigError(
				`ratchets[${i}].id ${JSON.stringify(id)} repeats ratchets[${folded}].id ${JSON.stringify(ratchets[folded].id)} in all but case`,
			);
	});
};

/** The checked `ratchets` list, each id once; empty when left out. */
const ratchetsOf = (list) => {
	if (!Array.isArray(list))
		throw new OdinConfigError('"ratchets" must be a list');
	const ratchets = list.map(ratchetOf);
	rejectRepeatedIds(ratchets);
	rejectTooManyRules(ratchets);
	return ratchets;
};

// `maturity`: how much checking the project wants. It sets the level for what only adds
// checks or informs (`odin migrations`, the Risk Rollup wording); standard, today's
// behaviour, when left out. It never relaxes a safety gate, since an agent can edit a
// repository file without being asked: what judges a range reads it at the merge-base
// and reports a range that lowers it (src/policy-at.ts).
export const MATURITY_LEVELS = ["prototype", "standard", "production"];
export const DEFAULT_MATURITY = "standard";

/** The checked `maturity`, standard when left out or null. */
const maturityOf = (value) => {
	if (value === undefined || value === null) return DEFAULT_MATURITY;
	if (MATURITY_LEVELS.includes(value)) return value;
	throw new OdinConfigError(
		`"maturity" must be one of ${MATURITY_LEVELS.join(", ")}, got ${JSON.stringify(value)}`,
	);
};

// `suite`: the full test suite's words (see the header). No command when left out.
export const SUITE_KEYS = ["command"];
const SUITE_EXAMPLE = ` — example: ${JSON.stringify({ command: ["pnpm", "test"] })}`;
const isWord = (word) => typeof word === "string" && word !== "";
const isWordList = (value) =>
	Array.isArray(value) && value.length > 0 && value.every(isWord);

/** The checked command `name`: its words, or null when left out. */
const commandOf = (name, command) => {
	if ((command ?? null) === null) return null;
	if (isWordList(command)) return [...command];
	throw new OdinConfigError(`${name} must be a list of words`);
};

/** The checked `suite` section: `{ command }`, null when left out. */
const suiteOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("suite must be an object");
	rejectUnknownKey("suite", section, SUITE_KEYS);
	return { command: commandOf("suite.command", section.command) };
};

// `mutation`: the mutation test command's words (see the header). None when left out.
export const MUTATION_KEYS = ["command"];
const MUTATION_EXAMPLE = ` — example: ${JSON.stringify({ command: ["stryker", "run", "--mutate", "{files:,}"] })}`;

/** The checked `mutation` section: `{ command }`, null when left out. */
const mutationOf = (section) => {
	if (!isObject(section))
		throw new OdinConfigError("mutation must be an object");
	rejectUnknownKey("mutation", section, MUTATION_KEYS);
	const command = commandOf("mutation.command", section.command);
	const problem = command === null ? null : placeholderProblem(command);
	if (problem !== null)
		throw new OdinConfigError(`mutation.command ${problem}`);
	return { command };
};

// `models`: the model an agent is started with (see the header), one key per role.
export const AGENT_MODELS = ["sonnet", "opus", "haiku", "fable"];
const MODELS_DEFAULTS = { mechanism_scout: null };
export const MODELS_KEYS = Object.keys(MODELS_DEFAULTS);
const MODELS_EXAMPLE = ` — example: ${JSON.stringify({ mechanism_scout: "fable" })}`;

const MODELS_FIELDS = MODELS_KEYS.map((key) => [
	key,
	(value) => AGENT_MODELS.includes(value),
	(value) =>
		`must be one of ${AGENT_MODELS.join(", ")}, got ${JSON.stringify(value)}`,
]);

/** The checked `models` section, each role left out at null. */
const modelsOf = (section) => {
	if (!isObject(section)) throw new OdinConfigError("models must be an object");
	rejectUnknownKey("models", section, MODELS_KEYS);
	rejectBadField("models", section, MODELS_FIELDS);
	return { ...MODELS_DEFAULTS, ...section };
};

// `test_groups`: which tests depend on which files (see the header).
export const TEST_GROUP_KEYS = ["name", "command", "paths", "root"];
const TEST_GROUP_EXAMPLE = ` — example: ${JSON.stringify({ name: "import in the browser", command: ["pnpm", "e2e:import"], paths: ["src/import/**", "e2e/import/**"] })}`;
const TEST_GROUP_FIELDS = [
	["name", (v) => isWord(v) && v.trim() !== "", () => "must be a text"],
	["command", isWordList, () => "must be a list of words"],
	...RATCHET_FIELDS.filter(([key]) => key === "paths"),
	...FIELDS.filter(([key]) => key === "root"),
];

/** One test group, checked, its `paths` without a leading `./`. */
const testGroupOf = (given, i) => {
	const at = `test_groups[${i}]`;
	if (!isObject(given)) throw new OdinConfigError(`${at} must be an object`);
	rejectUnknownKey(at, given, TEST_GROUP_KEYS);
	const group = { root: ".", ...given };
	rejectBadEntryField(at, group, TEST_GROUP_FIELDS);
	return { ...group, paths: group.paths.map(posix.normalize) };
};

/** The checked `test_groups` list; empty when left out. */
const testGroupsOf = (list) => {
	if (!Array.isArray(list))
		throw new OdinConfigError('"test_groups" must be a list');
	return list.map(withExample(testGroupOf, TEST_GROUP_EXAMPLE));
};

/** `text` parsed as JSON; throws an OdinConfigError when it is not JSON. The parser's
    message keeps its first line up to any quoted excerpt of the text, which could
    hold a secret. One leading byte order mark, which Windows PowerShell writes, is
    skipped; a UTF-16 file, read here as UTF-8, is told by its NUL characters. */
export const parseConfigJson = (text) => {
	if (text.includes("\0"))
		throw new OdinConfigError(
			"not valid JSON (it holds NUL characters, as a UTF-16 file does: save it as UTF-8)",
		);
	try {
		return JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch (error) {
		const why = String(error?.message ?? error)
			.split("\n")[0]
			.replace(/, (?:\.\.\.)?".*$/, "");
		throw new OdinConfigError(`not valid JSON (${why})`);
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

/** Throws unless the optional `$schema` is a text. */
const checkSchemaPointer = (config) => {
	if (SCHEMA_KEY in config && typeof config[SCHEMA_KEY] !== "string")
		throw new OdinConfigError(
			`"${SCHEMA_KEY}" must be a text, got ${JSON.stringify(config[SCHEMA_KEY])}`,
		);
};

/** The config in `text`, checked: `{ version: 1, runners, secrets, seam_fit }`; throws an OdinConfigError
    naming the first problem. */
export const parseOdinConfig = (text) => {
	const config = parseConfigJson(text);
	if (!isObject(config)) throw new OdinConfigError("must be a JSON object");
	checkVersion(config);
	const extra = Object.keys(config).find((key) => !TOP_KEYS.includes(key));
	if (extra !== undefined) throw unknownKey("", extra, TOP_KEYS);
	checkSchemaPointer(config);
	const runners = config.runners ?? [];
	if (!Array.isArray(runners))
		throw new OdinConfigError('"runners" must be a list');
	return {
		version: 1,
		runners: runners.map(withExample(entryOf, RUNNER_EXAMPLE)),
		secrets: secretsOf(config.secrets ?? {}),
		seam_fit: withExample(seamFitOf, SEAM_FIT_EXAMPLE)(config.seam_fit ?? {}),
		review: withExample(reviewOf, REVIEW_EXAMPLE)(config.review ?? {}),
		reprove: withExample(reproveOf, REPROVE_EXAMPLE)(config.reprove ?? {}),
		guidance: withExample(guidanceOf, GUIDANCE_EXAMPLE)(config.guidance ?? {}),
		architecture: withExample(
			architectureOf,
			ARCHITECTURE_EXAMPLE,
		)(config.architecture ?? {}),
		facts: withExample(factsOf, FACTS_EXAMPLE)(config.facts ?? {}),
		run: withExample(runOf, RUN_EXAMPLE)(config.run ?? {}),
		night: withExample(nightOf, NIGHT_EXAMPLE)(config.night ?? {}),
		ratchets: ratchetsOf(config.ratchets ?? []),
		maturity: maturityOf(config.maturity),
		suite: withExample(suiteOf, SUITE_EXAMPLE)(config.suite ?? {}),
		mutation: withExample(mutationOf, MUTATION_EXAMPLE)(config.mutation ?? {}),
		models: withExample(modelsOf, MODELS_EXAMPLE)(config.models ?? {}),
		test_groups: testGroupsOf(config.test_groups ?? []),
	};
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
const textUnder = (root) => {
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

/** `read()`, its OdinConfigError naming the main checkout `main` the file is in (null: the
    file is not there, the error stays as it is). */
const inMain = (main, read) => {
	try {
		return read();
	} catch (error) {
		if (main === null || !(error instanceof OdinConfigError)) throw error;
		throw new OdinConfigError(`in the main checkout ${main}: ${error.problem}`);
	}
};

/** The main checkout of the worktree at `root`, or null for none. */
const mainOf = (root) => {
	try {
		return mainCheckoutOf(root);
	} catch (error) {
		throw new OdinConfigError(error?.message ?? String(error));
	}
};

/** The config file that counts for the work tree at `root` (see the header): `{ text,
    main }`, `text` undefined when there is none, `main` the main checkout it was read from
    and null when it is `root`'s own. Throws an OdinConfigError when it cannot be read. */
export const findOdinConfig = (root) => {
	const own = textUnder(root);
	if (own !== undefined) return { text: own, main: null };
	const main = mainOf(root);
	const text = main === null ? undefined : inMain(main, () => textUnder(main));
	return { text, main: text === undefined ? null : main };
};

const readFrom = (main) => `${CONFIG_PATH} read from the main checkout ${main}`;

/** The line that says the config of the work tree at `root` is the main checkout's, in a
    list; empty when it is its own or there is none. Only for a command that prints as it
    goes (`odin queue`): any other says it through checkout-notes.mjs. */
export const sharedNote = (root) => {
	const { main } = findOdinConfig(root);
	return main === null ? [] : [readFrom(main)];
};

/** True when a config, broken or not, is under `root`. */
const hasConfig = (root) => {
	try {
		return textUnder(root) !== undefined;
	} catch {
		return true;
	}
};

/** The absolute path (`/`) of the config file to change for the work tree at `root`: the
    main checkout's when that one counts there, else its own, there or not. */
export const configFileOf = (root) => {
	let main = null;
	try {
		if (!hasConfig(root)) main = mainCheckoutOf(root);
	} catch {
		// The loader says what is wrong with the `.git` file; its own config is the one left.
	}
	const place = main !== null && hasConfig(main) ? main : root;
	return `${realPosix(place)}/${CONFIG_PATH}`;
};

/** The main checkout (`/`) whose config turns `review.cross` on for itself only, when
    that config counts at `root` for the rest; else null. */
export const crossOnlyIn = (root) => {
	const { text, main } = findOdinConfig(root);
	return main !== null && parseOdinConfig(text).review.cross !== null
		? main
		: null;
};

const isFolderAt = (root, folder) =>
	statSync(join(root, folder), { throwIfNoEntry: false })?.isDirectory() ===
	true;

/** `facts` with `python` and `astGrep` found from `root`, else from the main checkout: a
    gitignored venv is usually only there, and a path beside it counts from there. In
    neither, as written. */
const factsFrom = (facts, root, main) => {
	const fromMain = ["python", "astGrep"].flatMap((key) => {
		const path = facts[key];
		if (path === undefined || existsSync(resolve(root, path))) return [];
		const shared = resolve(main, path);
		return existsSync(shared) ? [[key, shared]] : [];
	});
	return { ...facts, ...Object.fromEntries(fromMain) };
};

/** The checked `config` of the main checkout `main` as it counts at `root`: without its
    `review.cross`, which is consent to send code to another model and holds only where it
    was given. */
const sharedWith = (root, main, config) => ({
	...config,
	review: { ...config.review, cross: null },
	facts: factsFrom(config.facts, root, main),
});

/** The config of the repository at `root` (findOdinConfig): the defaults when there is no
    `.odin/config.json`, else the file checked (parseOdinConfig), each runner `root` a
    folder that exists. One read from the main checkout is noted (checkout-notes.mjs), may
    have a runner `root` there, and counts as sharedWith says. Throws an OdinConfigError
    otherwise. */
export const loadOdinConfig = (root) => {
	const { text, main } = findOdinConfig(root);
	if (text === undefined)
		return {
			version: 1,
			runners: [],
			secrets: { allow: [], read_allow: [] },
			seam_fit: { ...SEAM_FIT_DEFAULTS },
			review: { cross: null },
			reprove: { shadow: null },
			guidance: { ...GUIDANCE_DEFAULTS },
			architecture: { ...ARCHITECTURE_DEFAULTS },
			facts: { ...FACTS_DEFAULTS },
			run: runOf({}),
			night: { ...NIGHT_DEFAULTS },
			ratchets: [],
			maturity: DEFAULT_MATURITY,
			suite: { command: null },
			mutation: { command: null },
			models: { ...MODELS_DEFAULTS },
			test_groups: [],
		};
	return inMain(main, () => {
		const config = parseOdinConfig(text);
		const places = main === null ? [root] : [root, main];
		config.runners.forEach((entry, i) => {
			if (!places.some((place) => isFolderAt(place, entry.root)))
				throw new OdinConfigError(
					`runners[${i}].root ${entry.root} is not a folder${RUNNER_EXAMPLE}`,
				);
		});
		if (main === null) return config;
		noteCheckout(readFrom(main));
		return sharedWith(root, main, config);
	});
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

/** True when a `secrets.allow` entry accepts a `ruleId` finding in the root-relative
    `path`: the one allow check `odin scan` and the `odin cross` pre-send gate share. A
    blob that could not be checked (UNCHECKED_RULE_IDS) is never allowed. */
export const allowsFinding = (allow, path, ruleId) =>
	!UNCHECKED_RULE_IDS.includes(ruleId) &&
	allow.some(
		(entry) => entry.rule_id === ruleId && matchesGlob(entry.path, path),
	);
