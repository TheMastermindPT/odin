// meta.ts — `odin --help` and `odin --version`, as commands like any other: they print an
// envelope too, so a caller parses every odin output the same way.

import { readFileSync } from "node:fs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";

const PACKAGE_JSON = new URL("../package.json", import.meta.url);

/** The plugin's version, from its package.json; throws when it cannot be read. */
const packageVersion = (): string => {
	const parsed: unknown = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8"));
	const version =
		typeof parsed === "object" && parsed !== null && "version" in parsed
			? parsed.version
			: undefined;
	if (typeof version !== "string" || version === "")
		throw new Error("package.json has no version");
	return version;
};

/** Throws a UsageError for any argument: these commands take none. */
const noArguments = (args: readonly string[]): void => {
	const { positionals } = parseCall(args, {});
	requirePositionals(positionals, 0, "nothing");
};

export const versionCommand: Command = {
	name: "version",
	summary: "Print the odin version.",
	usage: "odin --version",
	judges: false,
	dataSchema: schema.object({ version: schema.string() }),
	run: (args): CommandResult => {
		noArguments(args);
		const version = packageVersion();
		return {
			status: "ok",
			exitCode: 0,
			summary: `odin ${version}`,
			data: { version },
		};
	},
};

const COMMAND_ENTRY = schema.object({
	name: schema.string(),
	summary: schema.string(),
	usage: schema.string(),
});

/** `odin --help` over the commands `list` returns (the registry it lives in). */
export const helpCommand = (list: () => readonly Command[]): Command => ({
	name: "help",
	summary: "List the odin commands and how to call them.",
	usage: "odin --help",
	judges: false,
	dataSchema: schema.object({
		usage: schema.string(),
		commands: schema.array(COMMAND_ENTRY),
	}),
	run: (args): CommandResult => {
		noArguments(args);
		const commands = list().map(({ name, summary, usage }) => ({
			name,
			summary,
			usage,
		}));
		return {
			status: "ok",
			exitCode: 0,
			summary: `${commands.length} commands; \`odin <command> --schema\` prints a command's envelope schema`,
			data: {
				usage: "odin <command> [args] | odin <command> --schema",
				commands,
			},
		};
	},
});
