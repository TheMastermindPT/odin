// tests/odin-config-models.test.mjs: `models` of .odin/config.json, the model an Odin agent
// is started with, as the parser reads it and as `odin config model <role>` prints it for a
// caller that writes the agent's packet by hand. `odin packet --mode scout` names it too
// (odin-packet-scout.test.ts), and the other keys are in odin-config.test.mjs.

import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { validate } from "./helpers/json-schema.ts";
import { git, put, temps } from "./helpers/status.mjs";

const { temp, clean } = temps("odin-config-models-");
afterEach(clean);

const withModels = (models) => JSON.stringify({ version: 1, models });

describe("parseOdinConfig models", () => {
	it("names no model when left out, else one the Agent tool takes", () => {
		for (const text of ['{"version":1}', withModels(null), withModels({})])
			expect(parseOdinConfig(text).models).toEqual({ mechanism_scout: null });
		for (const mechanism_scout of ["sonnet", "opus", "haiku", "fable"])
			expect(parseOdinConfig(withModels({ mechanism_scout })).models).toEqual({
				mechanism_scout,
			});
	});

	it.each([
		...["Opus", "claude-opus", "inherit", "", 5, null].map((value) => [
			withModels({ mechanism_scout: value }),
			`models.mechanism_scout must be one of sonnet, opus, haiku, fable, got ${JSON.stringify(value)}`,
		]),
		[withModels([]), "models must be an object"],
		[
			withModels({ mechanism_scot: "opus" }),
			'models: unknown key "mechanism_scot"; did you mean "mechanism_scout"?',
		],
	])("%s is an error that says so", (text, problem) => {
		expect(() => parseOdinConfig(text)).toThrow(problem);
		expect(() => parseOdinConfig(text)).toThrow('{"mechanism_scout":"fable"}');
	});
});

describe("odin config model", () => {
	/** `odin config model ...args` in a repository whose config holds `text`. */
	const callIn = (text, args = ["mechanism_scout"]) => {
		const dir = temp();
		git(dir, "init", "-q", "-b", "main");
		if (text !== undefined) put(dir, ".odin/config.json", text);
		const { exitCode, text: out } = runCli(["config", "model", ...args], {
			cwd: dir,
		});
		return { exitCode, env: JSON.parse(out) };
	};

	it.each([
		["fable", withModels({ mechanism_scout: "fable" }), /^.*: fable \(/],
		[null, '{"version":1}', /not set, so .*start the agent without a model/],
		[null, undefined, /not set, so .*start the agent without a model/],
	])("prints %j", (model, text, summary) => {
		const { exitCode, env } = callIn(text);
		expect(exitCode).toBe(0);
		expect(env.data).toEqual({ role: "mechanism_scout", model });
		expect(env.summary).toMatch(summary);
		const schema = JSON.parse(
			runCli(["config", "--schema"], { cwd: tmpdir() }).text,
		);
		expect(validate(env, schema)).toEqual([]);
	});

	it.each([
		[
			"a bad value",
			withModels({ mechanism_scout: "huge" }),
			["mechanism_scout"],
			/\.odin\/config\.json: models\.mechanism_scout must be one of/,
		],
		[
			"an unknown role",
			undefined,
			["reviewer"],
			/unknown role: reviewer \(known: mechanism_scout\)/,
		],
		["no role", undefined, [], /missing role/],
		[
			"--out, which only the schema has",
			undefined,
			["mechanism_scout", "--out", "x"],
			/--out is for schema only/,
		],
	])("%s is broken, never read as not set", (_what, text, args, summary) => {
		const { exitCode, env } = callIn(text, args);
		expect(exitCode).toBe(2);
		expect(env.summary).toMatch(summary);
		expect(env.data).toBeNull();
	});
});
