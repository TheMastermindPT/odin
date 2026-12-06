// cli.ts — the `odin` dispatcher: `odin <command> [args]`, `odin <command> --schema`,
// `odin --help`, `odin --version`. Run by bin/odin (Node 24 strips the types).
//
// Every call prints exactly one JSON value on stdout: the command's envelope
// (contract.ts), or for `--schema` that command's envelope schema (exit 0, no
// repository needed). A call that cannot run (no command, unknown command, bad
// arguments, a command that throws) is a broken envelope with exit 2, never 0. A
// dispatcher-level failure, before any command is known, names the command `odin`.
//
// Importable: runCli (pure: argv and cwd in, text and exit code out), main.

import { useRealCwd } from "../skills/_shared/real-path.mjs";
import { approveCommand } from "./approve.ts";
import {
	brokenResult,
	type Command,
	type Context,
	type ExitCode,
	envelopeSchema,
	toEnvelope,
	UsageError,
} from "./contract.ts";
import { doctorCommand } from "./doctor.ts";
import { helpCommand, versionCommand } from "./meta.ts";
import { packetCommand } from "./packet.ts";
import { preflightCommand } from "./preflight.ts";
import { reproveRedCommand } from "./reprove-red.ts";
import { statsCommand } from "./stats.ts";

const COMMANDS: readonly Command[] = [
	helpCommand(() => COMMANDS),
	versionCommand,
	approveCommand,
	preflightCommand,
	reproveRedCommand,
	packetCommand,
	doctorCommand,
	statsCommand,
];

const ALIASES: { readonly [flag: string]: string } = {
	"--help": "help",
	"-h": "help",
	"--version": "version",
};

const USAGE = "odin <command> [args] | odin <command> --schema | odin --help";

/** The command `name` (or its alias) names, or undefined. */
const lookup = (name: string): Command | undefined =>
	COMMANDS.find((command) => command.name === (ALIASES[name] ?? name));

const DISPATCHER = { name: "odin", judges: false } as const;

export type CliOutput = { readonly text: string; readonly exitCode: ExitCode };

const json = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** The broken output of the dispatcher itself, before a command is known. */
const dispatchBroken = (message: string): CliOutput => {
	const { envelope, exitCode } = toEnvelope(
		DISPATCHER,
		brokenResult(new UsageError(message), USAGE),
	);
	return { text: json(envelope), exitCode };
};

/** Run `command` on `args`; anything it throws is its broken envelope. */
const runCommand = (
	command: Command,
	args: readonly string[],
	context: Context,
): CliOutput => {
	let result: ReturnType<Command["run"]>;
	try {
		result = command.run(args, context);
	} catch (error) {
		result = brokenResult(error, command.usage);
	}
	const { envelope, exitCode } = toEnvelope(command, result);
	return { text: json(envelope), exitCode };
};

/** The stdout text and exit code of `odin ...argv` run in `cwd`. */
export const runCli = (
	argv: readonly string[],
	context: Context,
): CliOutput => {
	const [name, ...args] = argv;
	if (name === undefined) return dispatchBroken("no command given");
	const command = lookup(name);
	if (command === undefined)
		return dispatchBroken(`unknown command: ${name} (see odin --help)`);
	if (args.length === 1 && args[0] === "--schema")
		return { text: json(envelopeSchema(command)), exitCode: 0 };
	return runCommand(command, args, context);
};

/** The entry point bin/odin calls: canonical cwd, run, print, set the exit code. */
export const main = (argv: readonly string[]): void => {
	let output: CliOutput;
	try {
		output = runCli(argv, { cwd: useRealCwd() });
	} catch (error) {
		const { envelope, exitCode } = toEnvelope(DISPATCHER, brokenResult(error));
		output = { text: json(envelope), exitCode };
	}
	process.stdout.write(output.text);
	process.exitCode = output.exitCode;
};
