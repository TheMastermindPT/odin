// config.ts: `odin config`, two subcommands. An action command (no verdict): exit 0 ok,
// exit 2 broken with data null.
//
// `odin config schema [--out <path>]`: the JSON Schema of `.odin/config.json`
// (config-schema.ts, built from the parser's own vocabularies), for an editor to check
// the file against through its `"$schema"` key. It needs no repository.
//
//   data.schema  the schema (draft 2020-12)
//   data.out     the file `--out` wrote it to, made absolute from the cwd, or null
//
// `--out` writes the file the way odin-dir.ts replaceFile does: whole or not at all, and a
// link at the path is replaced, never written through. Its folder is made when missing.
// The schema is a subcommand, not `odin config --schema`: that flag prints every
// command's envelope schema (cli.ts).
//
// `odin config model <role>`: the model the repository's config gives the agent of `role`
// (`models.<role>`), for a caller that writes that agent's packet by hand; `odin packet
// --mode scout` names it itself. A config that cannot be used is broken, never "not set".
//
//   data.role    the role
//   data.model   the model, or null when the config names none: the agent's own counts

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
	AGENT_MODELS,
	loadOdinConfig,
	MODELS_KEYS,
} from "../skills/_shared/odin-config.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { configSchema, configSchemaText } from "./config-schema.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitTop } from "./git.ts";
import { replaceFile } from "./odin-dir.ts";

const USAGE = "odin config schema [--out <path>] | odin config model <role>";

const DATA_SCHEMA = schema.oneOf(
	schema.object({
		schema: { type: "object" },
		out: schema.oneOf(schema.string(), schema.null()),
	}),
	schema.object({
		role: schema.oneOfValues(MODELS_KEYS),
		model: schema.oneOf(schema.oneOfValues(AGENT_MODELS), schema.null()),
	}),
);

/** One call: its words after the subcommand, its `--out` and its folder. */
type Call = {
	readonly words: readonly string[];
	readonly out: string | undefined;
	readonly cwd: string;
};

/** Writes `text` to `out` (from `cwd`), its folder made; returns the absolute path. */
const writeOut = (out: string, cwd: string, text: string): string => {
	const path = resolve(cwd, out);
	mkdirSync(dirname(path), { recursive: true });
	replaceFile(path, text);
	return path;
};

const schemaResult = ({ words, out: given, cwd }: Call): CommandResult => {
	requirePositionals(words, 0, "nothing");
	const built = configSchema();
	const out =
		given === undefined ? null : writeOut(given, cwd, configSchemaText(built));
	return {
		status: "ok",
		exitCode: 0,
		summary:
			out === null
				? "config schema: printed"
				: `config schema: written to ${out}`,
		data: { schema: built, out },
	};
};

const modelResult = ({ words, out, cwd }: Call): CommandResult => {
	if (out !== undefined) throw new UsageError("--out is for schema only");
	const known = MODELS_KEYS.join(", ");
	requirePositionals(words, 1, `role (known: ${known})`);
	const role = MODELS_KEYS.find((key) => key === words[0]);
	if (role === undefined)
		throw new UsageError(`unknown role: ${words[0]} (known: ${known})`);
	const model = loadOdinConfig(gitTop(cwd)).models[role];
	return {
		status: "ok",
		exitCode: 0,
		summary:
			model === null
				? `config model ${role}: not set, so its own model counts: start the agent without a model`
				: `config model ${role}: ${model} (pass it as the Agent tool's model)`,
		data: { role, model },
	};
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { positionals, values } = parseCall(args, {
		out: { type: "string" },
	});
	const [subcommand, ...words] = positionals;
	const call = { words, out: values.out, cwd };
	if (subcommand === "schema") return schemaResult(call);
	if (subcommand === "model") return modelResult(call);
	throw new UsageError(
		subcommand === undefined
			? "missing subcommand (schema or model)"
			: `unknown subcommand: ${subcommand} (only schema and model are known)`,
	);
};

export const configCommand: Command = {
	name: "config",
	summary:
		"Print the JSON Schema of .odin/config.json, built from the parser's own vocabularies, or write it with --out; or print the model the config gives an agent's role.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
