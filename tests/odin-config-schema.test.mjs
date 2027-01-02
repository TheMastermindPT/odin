// tests/odin-config-schema.test.mjs: `odin config schema [--out <path>]`, the draft
// 2020-12 JSON Schema of `.odin/config.json`, built from the parser's own vocabularies
// (skills/_shared/odin-config.mjs), never a copied list. The core proof is parity: over
// one sample per parser rule, the parser's accept or reject decision is the decision of
// the repo's own checker (src/json-schema-check.ts) on the generated schema. The few
// rules the checker's keywords cannot say (a glob's shape, a number's floor, a blank
// text) are listed apart: the parser rejects them, the schema lets them through.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import * as parser from "../skills/_shared/odin-config.mjs";
import { SECRET_RULE_IDS } from "../skills/_shared/secret-rules.mjs";
import { runCli } from "../src/cli.ts";
import { SCHEMA_DIALECT } from "../src/contract.ts";
import { validate } from "./helpers/json-schema.ts";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-config-schema-"));
	dirs.push(dir);
	return dir;
};

const call = (args, cwd = tmpdir()) => {
	const out = runCli(["config", ...args], { cwd });
	return { ...out, env: JSON.parse(out.text) };
};
const generated = () => call(["schema"]).env.data.schema;

const parserAccepts = (config) => {
	try {
		parser.parseOdinConfig(JSON.stringify(config));
		return true;
	} catch (error) {
		expect(error).toBeInstanceOf(parser.OdinConfigError);
		return false;
	}
};
const schemaAccepts = (config) => validate(config, generated()).length === 0;

const ENTRY = { match: "web/tests/e2e/**", runner: "playwright", root: "web" };
const ALLOW = { path: "fixtures/**", rule_id: "private-key", reason: "test" };
const READ = { path: ".env", reason: "local dev values" };
const RATCHET = { id: "todo", pattern: "TODO", paths: ["src/**"] };
const RULE = { id: "no-eval", rule: ".odin/rules/no-eval.yml" };
const NO_PATHS = { name: "pay", command: ["pnpm", "e2e:pay"] };
const GROUP = { ...NO_PATHS, paths: ["src/pay/**"] };
const v1 = (body) => ({ version: 1, ...body });

// One sample per parser rule: [what, config, the parser accepts it].
const PARITY = [
	["the minimal config", v1({}), true],
	[
		"every section given",
		{
			$schema: "./config.schema.json",
			version: 1,
			runners: [ENTRY, { ...ENTRY, root: "." }],
			secrets: { allow: [ALLOW], read_allow: [READ] },
			seam_fit: { max_areas: 0, max_modules: 4, max_layers: 2 },
			review: { cross: { driver: "agy", model: "m", effort: "high" } },
			guidance: { mode: "shadow", stale_after: 1, root_stale_after: 5 },
			architecture: { postgres_stats_env: "DATABASE_URL" },
			facts: { shadow: true },
			night: {
				...{ offer_from: "23:00", max_trials: 2 },
				...{ stop_at_week_percent: 80, command_minutes: 300 },
			},
			run: {
				max_features: 3,
				weekly_limit: {
					steps: [
						{ from: 80, max_features: 2 },
						{ from: 95, max_features: 0 },
					],
					ignore_if_reset_within_hours: 6,
				},
			},
			ratchets: [RATCHET],
			maturity: "production",
		},
		true,
	],
	["a suite command", v1({ suite: { command: ["pnpm", "test"] } }), true],
	[
		"a suite command as one text",
		v1({ suite: { command: "pnpm test" } }),
		false,
	],
	["a suite with an unknown key", v1({ suite: { run: ["pnpm"] } }), false],
	[
		"a mutation command",
		v1({ mutation: { command: ["tool", "{files}"] } }),
		true,
	],
	[
		"a mutation command as one text",
		v1({ mutation: { command: "tool {files}" } }),
		false,
	],
	["a model for the scout", v1({ models: { mechanism_scout: "fable" } }), true],
	["models null", v1({ models: null }), true],
	["models not an object", v1({ models: "opus" }), false],
	["models unknown key", v1({ models: { reviewer: "opus" } }), false],
	[
		"a test group",
		v1({ test_groups: [GROUP, { ...GROUP, root: "web" }] }),
		true,
	],
	["test_groups null", v1({ test_groups: null }), true],
	["test_groups not a list", v1({ test_groups: GROUP }), false],
	["a test group without paths", v1({ test_groups: [NO_PATHS] }), false],
	[
		"a test group unknown key",
		v1({ test_groups: [{ ...GROUP, files: [] }] }),
		false,
	],
	[
		"an unknown model for the scout",
		v1({ models: { mechanism_scout: "huge" } }),
		false,
	],
	["maturity prototype", v1({ maturity: "prototype" }), true],
	["maturity standard", v1({ maturity: "standard" }), true],
	["an unknown maturity", v1({ maturity: "prod" }), false],
	["a maturity not a text", v1({ maturity: 1 }), false],
	[
		"review.cross with its driver only",
		v1({ review: { cross: { driver: "auto" } } }),
		true,
	],
	[
		"empty sections",
		v1({
			secrets: {},
			seam_fit: {},
			review: {},
			guidance: {},
			architecture: {},
			facts: {},
			run: {},
		}),
		true,
	],
	// The parser reads a null section or list as left out.
	[
		"null sections and lists",
		v1({
			runners: null,
			secrets: { allow: null, read_allow: null },
			seam_fit: null,
			review: null,
			guidance: null,
			architecture: null,
			facts: null,
			run: null,
			ratchets: null,
			maturity: null,
			suite: null,
			mutation: null,
		}),
		true,
	],
	["not an object", [1], false],
	["version missing", {}, false],
	["version 2", { version: 2 }, false],
	["version as text", { version: "1" }, false],
	["an unknown top-level key", v1({ reviewers: {} }), false],
	["reprove.shadow two-sided", v1({ reprove: { shadow: "two-sided" } }), true],
	["reprove.shadow another value", v1({ reprove: { shadow: "on" } }), false],
	["reprove unknown key", v1({ reprove: { shadw: "two-sided" } }), false],
	["$schema not a text", v1({ $schema: 1 }), false],
	["$schema below the top", v1({ seam_fit: { $schema: "x" } }), false],
	["runners not a list", v1({ runners: {} }), false],
	["a runner entry not an object", v1({ runners: ["web"] }), false],
	[
		"a runner entry unknown key",
		v1({ runners: [{ ...ENTRY, command: "x" }] }),
		false,
	],
	[
		"an unknown runner",
		v1({ runners: [{ ...ENTRY, runner: "cypress" }] }),
		false,
	],
	[
		"a jest runner entry",
		v1({ runners: [{ ...ENTRY, runner: "jest" }] }),
		true,
	],
	[
		"a runner entry without match",
		v1({ runners: [{ runner: "vitest", root: "." }] }),
		false,
	],
	[
		"a runner entry without root",
		v1({ runners: [{ match: "x/**", runner: "vitest" }] }),
		false,
	],
	[
		"a match that is not a text",
		v1({ runners: [{ ...ENTRY, match: 3 }] }),
		false,
	],
	["secrets not an object", v1({ secrets: [] }), false],
	["secrets unknown key", v1({ secrets: { extra: [] } }), false],
	["secrets.allow not a list", v1({ secrets: { allow: {} } }), false],
	[
		"an allow entry unknown key",
		v1({ secrets: { allow: [{ ...ALLOW, note: "x" }] } }),
		false,
	],
	[
		"an unknown rule",
		v1({ secrets: { allow: [{ ...ALLOW, rule_id: "privat-key" }] } }),
		false,
	],
	[
		"an unallowable rule",
		v1({ secrets: { allow: [{ ...ALLOW, rule_id: "unreadable" }] } }),
		false,
	],
	[
		"an allow entry without reason",
		v1({ secrets: { allow: [{ path: "a", rule_id: "private-key" }] } }),
		false,
	],
	[
		"a reason that is not a text",
		v1({ secrets: { allow: [{ ...ALLOW, reason: 3 }] } }),
		false,
	],
	[
		"a read_allow entry with a rule",
		v1({ secrets: { read_allow: [{ ...READ, rule_id: "private-key" }] } }),
		false,
	],
	[
		"a read_allow entry without reason",
		v1({ secrets: { read_allow: [{ path: ".env" }] } }),
		false,
	],
	["seam_fit not an object", v1({ seam_fit: [] }), false],
	["seam_fit unknown key", v1({ seam_fit: { max_area: 3 } }), false],
	["a fractional threshold", v1({ seam_fit: { max_layers: 1.5 } }), false],
	["a threshold as text", v1({ seam_fit: { max_layers: "2" } }), false],
	["a null threshold", v1({ seam_fit: { max_layers: null } }), false],
	["review not an object", v1({ review: [] }), false],
	["review unknown key", v1({ review: { peer: { driver: "agy" } } }), false],
	["review.cross not an object", v1({ review: { cross: 1 } }), false],
	["review.cross null", v1({ review: { cross: null } }), false],
	["review.cross without driver", v1({ review: { cross: {} } }), false],
	["an unknown driver", v1({ review: { cross: { driver: "codex" } } }), false],
	[
		"an unknown effort",
		v1({ review: { cross: { driver: "agy", effort: "huge" } } }),
		false,
	],
	[
		"a model that is not a text",
		v1({ review: { cross: { driver: "agy", model: 3 } } }),
		false,
	],
	[
		"review.cross unknown key",
		v1({ review: { cross: { driver: "agy", drivr: "x" } } }),
		false,
	],
	["guidance not an object", v1({ guidance: [] }), false],
	["guidance unknown key", v1({ guidance: { colour: 1 } }), false],
	["an unknown guidance mode", v1({ guidance: { mode: "both" } }), false],
	["a fractional staleness", v1({ guidance: { stale_after: 1.5 } }), false],
	["a staleness as text", v1({ guidance: { root_stale_after: "5" } }), false],
	["architecture not an object", v1({ architecture: [] }), false],
	[
		"architecture unknown key",
		v1({ architecture: { postgres_url: "DB" } }),
		false,
	],
	[
		"a postgres_stats_env that is not a text",
		v1({ architecture: { postgres_stats_env: 3 } }),
		false,
	],
	[
		"a null postgres_stats_env",
		v1({ architecture: { postgres_stats_env: null } }),
		false,
	],
	["run not an object", v1({ run: [] }), false],
	["run unknown key", v1({ run: { max: 2 } }), false],
	[
		"a run.max_features that is a text",
		v1({ run: { max_features: "2" } }),
		false,
	],
	["night not an object", v1({ night: [] }), false],
	["night unknown key", v1({ night: { from: "23:00" } }), false],
	["a night.offer_from not a text", v1({ night: { offer_from: 23 } }), false],
	["an empty run.weekly_limit", v1({ run: { weekly_limit: {} } }), true],
	["run.weekly_limit not an object", v1({ run: { weekly_limit: 90 } }), false],
	[
		"run.weekly_limit unknown key",
		v1({ run: { weekly_limit: { step: [] } } }),
		false,
	],
	[
		"a run.weekly_limit step without its max_features",
		v1({ run: { weekly_limit: { steps: [{ from: 90 }] } } }),
		false,
	],
	["facts not an object", v1({ facts: [] }), false],
	["facts unknown key", v1({ facts: { shadw: true } }), false],
	[
		"a facts.shadow that is not true or false",
		v1({ facts: { shadow: 1 } }),
		false,
	],
	["a null facts.shadow", v1({ facts: { shadow: null } }), false],
	["a facts.astGrep path", v1({ facts: { astGrep: "../t/sg" } }), true],
	["a facts.astGrep that is not a text", v1({ facts: { astGrep: 1 } }), false],
	["ratchets not a list", v1({ ratchets: {} }), false],
	["a ratchet not an object", v1({ ratchets: ["todo"] }), false],
	[
		"a ratchet unknown key",
		v1({ ratchets: [{ ...RATCHET, pattrn: "x" }] }),
		false,
	],
	[
		"a ratchet with no pattern",
		v1({ ratchets: [{ id: "t", paths: ["a"] }] }),
		false,
	],
	["a ratchet id not a text", v1({ ratchets: [{ ...RATCHET, id: 3 }] }), false],
	[
		"a ratchet paths not a list",
		v1({ ratchets: [{ ...RATCHET, paths: "src/**" }] }),
		false,
	],
	[
		"a ratchet direction up",
		v1({ ratchets: [{ ...RATCHET, direction: "up" }] }),
		false,
	],
	[
		"a ratchet direction down",
		v1({ ratchets: [{ ...RATCHET, direction: "down" }] }),
		true,
	],
	// Case 13: the `rule` entry kind (Graduate-to-Rule S1).
	["a rule ratchet", v1({ ratchets: [RULE] }), true],
	[
		"a rule ratchet with paths and direction",
		v1({ ratchets: [{ ...RULE, paths: ["src/**"], direction: "down" }] }),
		true,
	],
	["a pattern and a rule ratchet", v1({ ratchets: [RATCHET, RULE] }), true],
	[
		"a ratchet with both pattern and rule",
		v1({ ratchets: [{ ...RATCHET, rule: RULE.rule }] }),
		false,
	],
	[
		"a rule ratchet unknown key",
		v1({ ratchets: [{ ...RULE, pattrn: "x" }] }),
		false,
	],
	[
		"a rule ratchet whose rule is not a text",
		v1({ ratchets: [{ ...RULE, rule: 3 }] }),
		false,
	],
	["a rule ratchet with no id", v1({ ratchets: [{ rule: RULE.rule }] }), false],
];

// Rules the checker's keywords (type, const, enum, properties, required,
// additionalProperties, items, oneOf) cannot say: the parser rejects, the schema accepts.
const PARSER_ONLY = [
	["an absolute match", v1({ runners: [{ ...ENTRY, match: "/abs/**" }] })],
	[
		"a match with braces",
		v1({ runners: [{ ...ENTRY, match: "web/{a,b}/**" }] }),
	],
	["a root that climbs out", v1({ runners: [{ ...ENTRY, root: "../web" }] })],
	[
		"an absolute allow path",
		v1({ secrets: { allow: [{ ...ALLOW, path: "/abs/**" }] } }),
	],
	["a blank reason", v1({ secrets: { allow: [{ ...ALLOW, reason: "  " }] } })],
	[
		"a read_allow path that climbs out",
		v1({ secrets: { read_allow: [{ ...READ, path: "../.env" }] } }),
	],
	["a negative threshold", v1({ seam_fit: { max_layers: -1 } })],
	["a staleness of 0", v1({ guidance: { stale_after: 0 } })],
	["an empty model", v1({ review: { cross: { driver: "agy", model: "" } } })],
	[
		"a lower-case postgres_stats_env",
		v1({ architecture: { postgres_stats_env: "database_url" } }),
	],
	[
		"a URL in place of the variable's name",
		v1({ architecture: { postgres_stats_env: "postgres://u:p@h/db" } }),
	],
	[
		"an empty postgres_stats_env",
		v1({ architecture: { postgres_stats_env: "" } }),
	],
	["a ratchet id with a space", v1({ ratchets: [{ ...RATCHET, id: "a b" }] })],
	["an empty ratchet pattern", v1({ ratchets: [{ ...RATCHET, pattern: "" }] })],
	[
		"a ratchet regex that does not compile",
		v1({ ratchets: [{ ...RATCHET, pattern: "re:(" }] }),
	],
	["an empty ratchet paths", v1({ ratchets: [{ ...RATCHET, paths: [] }] })],
	[
		"a ratchet path that climbs out",
		v1({ ratchets: [{ ...RATCHET, paths: ["../x"] }] }),
	],
	["a repeated ratchet id", v1({ ratchets: [RATCHET, RATCHET] })],
	[
		"a rule path outside .odin/rules/",
		v1({ ratchets: [{ ...RULE, rule: "src/x.yml" }] }),
	],
	[
		"a rule path that climbs out",
		v1({ ratchets: [{ ...RULE, rule: ".odin/rules/../x.yml" }] }),
	],
	[
		"a sixteenth rule ratchet",
		v1({
			ratchets: Array.from({ length: 16 }, (_, i) => ({
				id: `r${i}`,
				rule: `.odin/rules/r${i}.yml`,
			})),
		}),
	],
];

describe("the parser and the generated schema agree", () => {
	it.each(PARITY)("%s", (_what, config, accepted) => {
		expect(parserAccepts(config)).toBe(accepted);
		expect(schemaAccepts(config)).toBe(accepted);
	});

	it.each(PARSER_ONLY)(
		"%s: the parser rejects it, the schema cannot say so",
		(_what, config) => {
			expect(parserAccepts(config)).toBe(false);
			expect(schemaAccepts(config)).toBe(true);
		},
	);
});

/** The object schema at `path` (`a.b`, `[]` for a list's items), its null branch
    dropped. */
const nodeAt = (root, path) =>
	path
		.split(/\.|(?=\[\])/)
		.filter((part) => part !== "")
		.reduce((node, part) => {
			const object = node.oneOf
				? node.oneOf.find((b) => b.type !== "null")
				: node;
			return part === "[]" ? object.items : object.properties[part];
		}, root);
/** The object schema at `path`; a `#<n>` suffix picks the nth object branch of a
    node that holds several (a ratchet is a pattern or a rule entry). */
const objectAt = (root, at) => {
	const [path, branch = "0"] = at.split("#");
	const node = nodeAt(root, path);
	if (!node.oneOf) return node;
	return node.oneOf.filter((b) => b.type !== "null")[Number(branch)];
};

// Each key list the parser exports, where it is in the config, and its value.
const KEY_LISTS = [
	["TOP_KEYS", "", () => parser.TOP_KEYS],
	["ENTRY_KEYS", "runners[]", () => parser.ENTRY_KEYS],
	["SECRETS_KEYS", "secrets", () => parser.SECRETS_KEYS],
	["ALLOW_KEYS", "secrets.allow[]", () => parser.ALLOW_KEYS],
	["READ_ALLOW_KEYS", "secrets.read_allow[]", () => parser.READ_ALLOW_KEYS],
	["SEAM_FIT_KEYS", "seam_fit", () => parser.SEAM_FIT_KEYS],
	["REVIEW_KEYS", "review", () => parser.REVIEW_KEYS],
	["CROSS_KEYS", "review.cross", () => parser.CROSS_KEYS],
	["REPROVE_KEYS", "reprove", () => parser.REPROVE_KEYS],
	["GUIDANCE_KEYS", "guidance", () => parser.GUIDANCE_KEYS],
	["ARCHITECTURE_KEYS", "architecture", () => parser.ARCHITECTURE_KEYS],
	["FACTS_KEYS", "facts", () => parser.FACTS_KEYS],
	["SUITE_KEYS", "suite", () => parser.SUITE_KEYS],
	["MUTATION_KEYS", "mutation", () => parser.MUTATION_KEYS],
	["MODELS_KEYS", "models", () => parser.MODELS_KEYS],
	["TEST_GROUP_KEYS", "test_groups[]", () => parser.TEST_GROUP_KEYS],
	["RUN_KEYS", "run", () => parser.RUN_KEYS],
	["NIGHT_KEYS", "night", () => parser.NIGHT_KEYS],
	["WEEKLY_KEYS", "run.weekly_limit", () => parser.WEEKLY_KEYS],
	[
		"WEEKLY_STEP_KEYS",
		"run.weekly_limit.steps[]",
		() => parser.WEEKLY_STEP_KEYS,
	],
	["RATCHET_KEYS", "ratchets[]#0", () => parser.RATCHET_KEYS],
	["RULE_RATCHET_KEYS", "ratchets[]#1", () => parser.RULE_RATCHET_KEYS],
];

describe("the schema is built from the parser's vocabularies", () => {
	it("is a draft 2020-12 schema for .odin/config.json", () => {
		const schema = generated();
		expect(schema.$schema).toBe(SCHEMA_DIALECT);
		expect(schema.title).toContain(parser.CONFIG_PATH);
	});

	it("every key list the parser exports is placed here", () => {
		const exported = Object.keys(parser).filter((name) =>
			name.endsWith("_KEYS"),
		);
		expect(exported.sort()).toEqual(KEY_LISTS.map(([name]) => name).sort());
	});

	it.each(KEY_LISTS)(
		"%s is exactly the closed object at %j",
		(_name, path, keys) => {
			expect(keys().length).toBeGreaterThan(0);
			const node = objectAt(generated(), path);
			expect(Object.keys(node.properties)).toEqual([...keys()]);
			expect(node.additionalProperties).toBe(false);
		},
	);

	it.each([
		["runners[].runner", () => parser.RUNNER_NAMES],
		["secrets.allow[].rule_id", () => SECRET_RULE_IDS],
		["review.cross.driver", () => parser.CROSS_DRIVERS],
		["review.cross.effort", () => parser.CROSS_EFFORTS],
		["reprove.shadow", () => parser.REPROVE_SHADOWS],
		["guidance.mode", () => parser.GUIDANCE_MODES],
		["models.mechanism_scout", () => parser.AGENT_MODELS],
		["ratchets[].direction", () => parser.RATCHET_DIRECTIONS],
	])("%s is the parser's own enum", (path, values) => {
		expect(values().length).toBeGreaterThan(0);
		expect(nodeAt(generated(), path).enum).toEqual([...values()]);
	});
});

describe("odin config schema", () => {
	it("prints a contract-1 envelope, exit 0, outside any repository, writing nothing", () => {
		const { exitCode, env } = call(["schema"]);
		expect(exitCode).toBe(0);
		expect(env).toMatchObject({
			contract: 1,
			command: "config",
			status: "ok",
			data: { out: null },
		});
		expect(env.data.schema.$schema).toBe(SCHEMA_DIALECT);
		const envelopeSchema = JSON.parse(
			runCli(["config", "--schema"], { cwd: tmpdir() }).text,
		);
		expect(validate(env, envelopeSchema)).toEqual([]);
	});

	it("--out writes the same schema to the file, its folder made", () => {
		const dir = scratch();
		const { exitCode, env } = call(
			["schema", "--out", "sub/config.schema.json"],
			dir,
		);
		expect(exitCode).toBe(0);
		const path = resolve(dir, "sub/config.schema.json");
		expect(env.data.out).toBe(path);
		expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(env.data.schema);
	});

	it.each([
		[[], /missing subcommand/],
		[["init"], /unknown subcommand: init/],
		[["schema", "extra"], /unexpected argument: extra/],
		[["schema", "--loud"], /Unknown option/],
	])("%j is broken with the usage", (args, summary) => {
		const { exitCode, env } = call(args);
		expect(exitCode).toBe(2);
		expect(env.summary).toMatch(summary);
		expect(env.diagnostics).toContain(
			"usage: odin config schema [--out <path>] | odin config model <role>",
		);
	});

	it("odin --help lists config, and the copied-plugin smoke requires it", () => {
		const help = JSON.parse(runCli(["--help"], { cwd: tmpdir() }).text);
		expect(help.data.commands.map((c) => c.name)).toContain("config");
		expect(REQUIRED_COMMANDS).toContain("config");
	});
});
