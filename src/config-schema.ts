// config-schema.ts: the draft 2020-12 JSON Schema of `.odin/config.json`, built from the
// parser's own vocabularies (skills/_shared/odin-config.mjs: its key lists and enums;
// secret-rules.mjs: the rule ids), so the schema and the one strict reader never drift
// apart. Each part is a closed object (`additionalProperties: false`) over exactly the
// parser's key list for it; a key list with a key this file gives no type to, or a type
// for a key the list lacks, throws when the schema is built.
//
// It uses only the keywords src/json-schema-check.ts reads, so the parity test can check
// it with that same checker. The parser also rejects what those keywords cannot say: a
// glob's or folder's shape, a threshold below its floor, a blank text.
//
// The parser reads a null section, or a null `secrets.allow` or `secrets.read_allow`, as
// left out, so the schema allows null there too.
//
// Importable: configSchema, configSchemaText.

import {
	AGENT_MODELS,
	ALLOW_KEYS,
	ARCHITECTURE_KEYS,
	CONFIG_PATH,
	CROSS_DRIVERS,
	CROSS_EFFORTS,
	CROSS_KEYS,
	ENTRY_KEYS,
	FACTS_KEYS,
	GUIDANCE_KEYS,
	GUIDANCE_MODES,
	MATURITY_LEVELS,
	MODELS_KEYS,
	MUTATION_KEYS,
	NIGHT_KEYS,
	RATCHET_DIRECTIONS,
	RATCHET_KEYS,
	READ_ALLOW_KEYS,
	REPROVE_KEYS,
	REPROVE_SHADOWS,
	REVIEW_KEYS,
	RULE_RATCHET_KEYS,
	RUN_KEYS,
	RUNNER_NAMES,
	SEAM_FIT_KEYS,
	SECRETS_KEYS,
	SUITE_KEYS,
	TEST_GROUP_KEYS,
	TOP_KEYS,
	WEEKLY_KEYS,
	WEEKLY_STEP_KEYS,
} from "../skills/_shared/odin-config.mjs";
import { SECRET_RULE_IDS } from "../skills/_shared/secret-rules.mjs";
import { type JsonSchema, SCHEMA_DIALECT, schema } from "./contract.ts";

type Fields = { readonly [key: string]: JsonSchema };

/** The closed object over exactly `keys`, each typed by `fields`; throws when the two
    name different keys. */
const closed = (
	where: string,
	keys: readonly string[],
	fields: Fields,
	required: readonly string[] = [],
): JsonSchema => {
	const untyped = keys.filter((key) => !Object.hasOwn(fields, key));
	const unlisted = Object.keys(fields).filter((key) => !keys.includes(key));
	if (untyped.length > 0 || unlisted.length > 0)
		throw new Error(
			`config schema ${where}: the parser's keys and the schema's differ (untyped: ${untyped.join(", ") || "none"}; not in the parser: ${unlisted.join(", ") || "none"})`,
		);
	const properties = Object.fromEntries(
		keys.map((key) => [key, fields[key] as JsonSchema]),
	);
	return schema.object(properties, required);
};

/** `value`, or null: what the parser reads as left out. */
const orNull = (value: JsonSchema): JsonSchema =>
	schema.oneOf(value, schema.null());

const text = schema.string;
const integer = schema.integer;

const RUNNER_ENTRY = closed(
	"runners[]",
	ENTRY_KEYS,
	{ match: text(), runner: schema.oneOfValues(RUNNER_NAMES), root: text() },
	ENTRY_KEYS,
);

const ALLOW_ENTRY = closed(
	"secrets.allow[]",
	ALLOW_KEYS,
	{
		path: text(),
		rule_id: schema.oneOfValues(SECRET_RULE_IDS),
		reason: text(),
	},
	ALLOW_KEYS,
);

const READ_ALLOW_ENTRY = closed(
	"secrets.read_allow[]",
	READ_ALLOW_KEYS,
	{ path: text(), reason: text() },
	READ_ALLOW_KEYS,
);

const SECRETS = closed("secrets", SECRETS_KEYS, {
	allow: orNull(schema.array(ALLOW_ENTRY)),
	read_allow: orNull(schema.array(READ_ALLOW_ENTRY)),
});

const SEAM_FIT = closed(
	"seam_fit",
	SEAM_FIT_KEYS,
	Object.fromEntries(SEAM_FIT_KEYS.map((key) => [key, integer()])),
);

const CROSS = closed(
	"review.cross",
	CROSS_KEYS,
	{
		driver: schema.oneOfValues(CROSS_DRIVERS),
		model: text(),
		effort: schema.oneOfValues(CROSS_EFFORTS),
	},
	["driver"],
);

const REVIEW = closed("review", REVIEW_KEYS, { cross: CROSS });

const REPROVE = closed("reprove", REPROVE_KEYS, {
	shadow: schema.oneOfValues(REPROVE_SHADOWS),
});

const GUIDANCE = closed("guidance", GUIDANCE_KEYS, {
	mode: schema.oneOfValues(GUIDANCE_MODES),
	stale_after: integer(),
	root_stale_after: integer(),
});

// The variable-name rule (`^[A-Z_][A-Z0-9_]*$`) is the parser's alone.
const ARCHITECTURE = closed("architecture", ARCHITECTURE_KEYS, {
	postgres_stats_env: text(),
});

const FACTS = closed("facts", FACTS_KEYS, {
	shadow: schema.boolean(),
	python: text(),
	astGrep: text(),
});

// A word list that is not empty, with no empty word, is the parser's alone.
const SUITE = closed("suite", SUITE_KEYS, {
	command: orNull(schema.array(text())),
});
// So are a word list that is not empty and the placeholders it may hold.
const MUTATION = closed("mutation", MUTATION_KEYS, {
	command: orNull(schema.array(text())),
});
const MODELS = closed(
	"models",
	MODELS_KEYS,
	Object.fromEntries(
		MODELS_KEYS.map((role) => [role, schema.oneOfValues(AGENT_MODELS)]),
	),
);
// Empty texts and lists, and the shape of a glob or a folder, are the parser's alone.
const TEST_GROUP = closed(
	"test_groups[]",
	TEST_GROUP_KEYS,
	{
		name: text(),
		command: schema.array(text()),
		paths: schema.array(text()),
		root: text(),
	},
	["name", "command", "paths"],
);
// The shape of a time of the day and the ranges of the numbers are the parser's alone.
const NIGHT = closed("night", NIGHT_KEYS, {
	offer_from: text(),
	max_trials: integer(),
	stop_at_week_percent: integer(),
	command_minutes: integer(),
});
// The ranges of these numbers are the parser's alone.
const WEEKLY_STEP = closed(
	"run.weekly_limit.steps[]",
	WEEKLY_STEP_KEYS,
	{ from: integer(), max_features: integer() },
	WEEKLY_STEP_KEYS,
);
const WEEKLY = closed("run.weekly_limit", WEEKLY_KEYS, {
	steps: schema.array(WEEKLY_STEP),
	ignore_if_reset_within_hours: integer(),
});
const RUN = closed("run", RUN_KEYS, {
	max_features: integer(),
	weekly_limit: WEEKLY,
});

// The id's shape, a pattern that compiles, a glob's shape, a rule path under
// .odin/rules/, unique ids and the rule-entry cap are the parser's alone. A ratchet is
// a pattern entry or a rule entry: each closed, so one with both matches neither.
const RATCHET_ENTRY = schema.oneOf(
	closed(
		"ratchets[] (pattern)",
		RATCHET_KEYS,
		{
			id: text(),
			pattern: text(),
			paths: schema.array(text()),
			direction: schema.oneOfValues(RATCHET_DIRECTIONS),
		},
		["id", "pattern", "paths"],
	),
	closed(
		"ratchets[] (rule)",
		RULE_RATCHET_KEYS,
		{
			id: text(),
			rule: text(),
			paths: schema.array(text()),
			direction: schema.oneOfValues(RATCHET_DIRECTIONS),
		},
		["id", "rule"],
	),
);

/** The JSON Schema of `.odin/config.json`. */
export const configSchema = (): JsonSchema => ({
	$schema: SCHEMA_DIALECT,
	$id: "https://github.com/TheMastermindPT/odin/schemas/config-1.json",
	title: `odin ${CONFIG_PATH} (version 1)`,
	...closed(
		"top level",
		TOP_KEYS,
		{
			$schema: text(),
			version: schema.constant(1),
			runners: orNull(schema.array(RUNNER_ENTRY)),
			secrets: orNull(SECRETS),
			seam_fit: orNull(SEAM_FIT),
			review: orNull(REVIEW),
			reprove: orNull(REPROVE),
			guidance: orNull(GUIDANCE),
			architecture: orNull(ARCHITECTURE),
			facts: orNull(FACTS),
			run: orNull(RUN),
			night: orNull(NIGHT),
			ratchets: orNull(schema.array(RATCHET_ENTRY)),
			maturity: orNull(schema.oneOfValues(MATURITY_LEVELS)),
			suite: orNull(SUITE),
			mutation: orNull(MUTATION),
			models: orNull(MODELS),
			test_groups: orNull(schema.array(TEST_GROUP)),
		},
		["version"],
	),
});

/** The schema as the text of its file: tab-indented JSON with a final newline, as
    `odin config schema --out` and `odin init` write it. */
export const configSchemaText = (built: JsonSchema = configSchema()): string =>
	`${JSON.stringify(built, null, "\t")}\n`;
