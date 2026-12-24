// meta.ts — `odin --help` and `odin --version`, as commands like any other: they print an
// envelope too, so a caller parses every odin output the same way. `odin help <command>`
// (and `odin <command> --help`, which the dispatcher turns into it) prints the same
// envelope with only that command's entry.

import { readFileSync } from "node:fs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";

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

// `details` only for a command that has some.
const COMMAND_ENTRY = schema.object(
	{
		name: schema.string(),
		summary: schema.string(),
		usage: schema.string(),
		details: schema.array(schema.string()),
	},
	["name", "summary", "usage"],
);

/** How `odin` is called: the dispatcher's usage line, and help's `data.usage`. */
export const ODIN_USAGE =
	"odin <command> [args] | odin <command> --schema | odin --help | odin <command> --help";

type CommandEntry = Pick<Command, "name" | "summary" | "usage" | "details">;

const entryOf = ({ name, summary, usage, details }: Command): CommandEntry => ({
	name,
	summary,
	usage,
	...(details === undefined ? {} : { details }),
});

/** The help result over `commands`: the summary says what they are. */
const helpResult = (
	summary: string,
	commands: readonly CommandEntry[],
): CommandResult => ({
	status: "ok",
	exitCode: 0,
	summary,
	data: { usage: ODIN_USAGE, commands },
});

/** The help of the one command `name` in `registry`; throws a UsageError when the
    registry has none of that name. */
const oneCommandHelp = (
	registry: readonly Command[],
	name: string,
): CommandResult => {
	const command = registry.find((entry) => entry.name === name);
	if (command === undefined)
		throw new UsageError(`unknown command: ${name} (see odin --help)`);
	return helpResult(`${command.name}: ${command.summary}`, [entryOf(command)]);
};

/** `odin --help` over the commands `list` returns (the registry it lives in), or,
    given one command name, that command's help alone. */
export const helpCommand = (list: () => readonly Command[]): Command => ({
	name: "help",
	summary: "List the odin commands and how to call them.",
	usage: "odin --help | odin <command> --help",
	judges: false,
	dataSchema: schema.object({
		usage: schema.string(),
		commands: schema.array(COMMAND_ENTRY),
	}),
	run: (args): CommandResult => {
		const { positionals } = parseCall(args, {});
		const [name] = positionals;
		if (name === undefined) {
			const commands = list().map(entryOf);
			return helpResult(
				`${commands.length} commands; \`odin <command> --schema\` prints a command's envelope schema`,
				commands,
			);
		}
		requirePositionals(positionals, 1, "command");
		return oneCommandHelp(list(), name);
	},
});
