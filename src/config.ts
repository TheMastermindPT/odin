// config.ts: `odin config schema [--out <path>]`, the JSON Schema of `.odin/config.json`
// (config-schema.ts, built from the parser's own vocabularies), for an editor to check
// the file against through its `"$schema"` key. An action command (no verdict): exit 0
// ok, exit 2 broken with data null. It needs no repository.
//
//   data.schema  the schema (draft 2020-12)
//   data.out     the file `--out` wrote it to, made absolute from the cwd, or null
//
// `--out` writes the file the way odin-dir.ts replaceFile does: whole or not at all, and a
// link at the path is replaced, never written through. Its folder is made when missing.
// The schema is a subcommand, not `odin config --schema`: that flag prints every
// command's envelope schema (cli.ts).

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseCall, requirePositionals } from "./args.ts";
import { configSchema, configSchemaText } from "./config-schema.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { replaceFile } from "./odin-dir.ts";

const USAGE = "odin config schema [--out <path>]";

const DATA_SCHEMA = schema.object({
	schema: { type: "object" },
	out: schema.oneOf(schema.string(), schema.null()),
});

/** Writes `text` to `out` (from `cwd`), its folder made; returns the absolute path. */
const writeOut = (out: string, cwd: string, text: string): string => {
	const path = resolve(cwd, out);
	mkdirSync(dirname(path), { recursive: true });
	replaceFile(path, text);
	return path;
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { positionals, values } = parseCall(args, {
		out: { type: "string" },
	});
	requirePositionals(positionals, 1, "subcommand (schema)");
	if (positionals[0] !== "schema")
		throw new UsageError(
			`unknown subcommand: ${positionals[0]} (only schema is known)`,
		);
	const built = configSchema();
	const out =
		values.out === undefined
			? null
			: writeOut(values.out, cwd, configSchemaText(built));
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

export const configCommand: Command = {
	name: "config",
	summary:
		"Print the JSON Schema of .odin/config.json, built from the parser's own vocabularies, or write it with --out.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
