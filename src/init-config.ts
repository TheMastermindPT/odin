// init-config.ts: the `.odin/config.json` `odin init` proposes, and what it tells the
// developer to confirm.
//
// Odin works with no config file, so the proposal is the least that names the file:
// `{ "$schema": "./config.schema.json", "version": 1 }` in either profile, the schema
// file (config-schema.ts configSchemaText) written beside it so editors suggest the
// settings. An existing config is merged, never dropped: its keys are kept as they are
// and in their order; only a missing `version` is added (after `$schema`, else first)
// and, in the solo profile, a missing `$schema` (first). An existing team config is
// shared, so it never gets a `$schema` it lacks: a teammate's run never proposes
// changing it. An existing `$schema` is kept as written. The schema file is planned only
// for a config that points at it (pointsAtSchema). When nothing is missing the file is
// left as written, its spacing included. The merged config must pass the one parser
// (odin-config.mjs parseOdinConfig); a config it rejects throws its OdinConfigError,
// which names the problem, and init is broken.
//
// Suite: `suite.command` is set only from `odin init --suite`, merged into an existing
// `suite` section; when it already holds the same words the file is left as written.
// A detected suite (init-suite.ts) is only proposed, never written.
//
// Runners: the config gets a `runners` entry only to settle a test whose runner
// detection cannot tell (runners.mjs, read through doctor-runners.ts runnerDiagnostics,
// as `odin doctor` reads it). The detector never ranks the runners it cannot choose
// between, so no choice is deterministic: no entry is written and each such test is
// listed in the diagnostics for the developer to settle by hand.
//
// ast-grep: needed to read JS/TS tests; a repository that has some and no usable ast-grep
// is told at once (doctor-ast-grep.ts, as `odin doctor` says it).
//
// Importable: SCHEMA_FILE, pointsAtSchema, planConfig, runnerNotes, astGrepNotes.

import {
	CONFIG_PATH,
	type OdinConfig,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { detectRunners } from "../skills/_shared/runners.mjs";
import { astGrepProblem } from "./doctor-ast-grep.ts";
import { runnerDiagnostics } from "./doctor-runners.ts";
import { listFiles } from "./git.ts";

export const SCHEMA_FILE = ".odin/config.schema.json";
const SCHEMA_REF = "./config.schema.json";

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON object in `text`; anything else throws the parser's own error. */
const objectOf = (text: string): Json => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		value = undefined;
	}
	if (isObject(value)) return value;
	parseOdinConfig(text);
	throw new Error(`${CONFIG_PATH}: must be a JSON object`);
};

/** `config` with `$schema` added first when missing; any `$schema` is kept. */
const withSchema = (config: Json): Json =>
	"$schema" in config ? config : { $schema: SCHEMA_REF, ...config };

/** True when the `$schema` of `config` names the schema file beside it. */
export const pointsAtSchema = ({ $schema: ref }: Json): boolean =>
	typeof ref === "string" && ref.replace(/^\.\//, "") === SCHEMA_REF.slice(2);

/** `config` with `version: 1` added after `$schema` (else first) when missing. */
const withVersion = (config: Json): Json =>
	"version" in config
		? config
		: {
				...("$schema" in config ? { $schema: config.$schema } : {}),
				version: 1,
				...config,
			};

const sameWords = (a: unknown, b: readonly string[]): boolean =>
	Array.isArray(a) && a.length === b.length && a.every((w, i) => w === b[i]);

/** `config` with `suite.command` set to `words` (null: left as it is); the same object
    when it already holds them, so its text is kept. */
const withSuite = (config: Json, words: readonly string[] | null): Json => {
	if (words === null) return config;
	const suite = isObject(config.suite) ? config.suite : {};
	if (sameWords(suite.command, words)) return config;
	return { ...config, suite: { ...suite, command: [...words] } };
};

const configText = (config: Json): string =>
	`${JSON.stringify(config, null, "\t")}\n`;

export type ConfigPlan = {
	readonly config: Json;
	/** The checked config, as the parser reads it. */
	readonly parsed: OdinConfig;
	readonly text: string;
};

/** The proposed config, given the file's text now (`before`, undefined: no file), with
    `suite.command` set to `suite` when it is not null (`odin init --suite`). */
export const planConfig = (
	before: string | undefined,
	team: boolean,
	suite: readonly string[] | null = null,
): ConfigPlan => {
	const raw = before === undefined ? {} : objectOf(before);
	const pointed = before === undefined || !team ? withSchema(raw) : raw;
	const config = withSuite(withVersion(pointed), suite);
	const parsed = parseOdinConfig(JSON.stringify(config));
	const kept = before !== undefined && config === raw;
	return { config, parsed, text: kept ? before : configText(config) };
};

/** One diagnostic per test whose runner detection cannot tell, with `parsed` applied. */
export const runnerNotes = (root: string, parsed: OdinConfig): string[] => {
	const paths = listFiles(root);
	const options = { config: parsed };
	const found = detectRunners(root, paths, options);
	return runnerDiagnostics(root, paths, found, options).map(
		(problem) =>
			`runners: ${problem}; no runner is guessed and none is written: confirm which runner runs it with a "runners" entry in ${CONFIG_PATH}`,
	);
};

/** One diagnostic when the repository has JS/TS tests and no ast-grep Odin can use: why,
    and the command that installs it, which init never runs. */
export const astGrepNotes = (root: string, parsed: OdinConfig): string[] => {
	const search = { root, configured: parsed.facts.astGrep };
	const problem = astGrepProblem(search, listFiles(root));
	return problem === null ? [] : [`ast-grep: ${problem}`];
};
