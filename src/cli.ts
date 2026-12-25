// cli.ts — the `odin` dispatcher: `odin <command> [args]`, `odin <command> --schema`,
// `odin <command> --help` (or `-h`), `odin --help`, `odin --version`, and on any of them
// `--get <dotted.field>` to print one value instead of the whole JSON (cli-get.ts). Run by bin/odin
// (Node 24 strips the types). `--schema` and `--help` are taken only as a command's
// one argument, so a `--help` for a wrapped runner after `--` reaches the command.
//
// Every call prints exactly one JSON value on stdout: the command's envelope
// (contract.ts), or for `--schema` that command's envelope schema (exit 0, no
// repository needed); only an ok result that carries readable `text` prints that
// instead. A call that cannot run (no command, unknown command, bad
// arguments, a command that throws) is a broken envelope with exit 2, never 0. A
// dispatcher-level failure, before any command is known, names the command `odin`.
//
// A live command (contract.ts `live`, odin queue) is the one exception: stdout and the
// exit code belong to the program it runs, and an envelope comes only when it is broken or
// it ran no program.
//
// A call that used the config of the main checkout from a linked worktree, or could not
// tell where that is, says so in one diagnostic (checkout-notes.mjs), whatever the command.
// A call that cmd.exe cut at a line break (cmd-line.ts) is broken before anything runs.
//
// Importable: runCli (pure: argv and cwd in, text and exit code out), commandOutput, main.

import { collectNotes } from "../skills/_shared/checkout-notes.mjs";
import { useRealCwd } from "../skills/_shared/real-path.mjs";
import { acceptCommand } from "./accept.ts";
import { approveCommand } from "./approve.ts";
import { boardCommand } from "./board.ts";
import { cleanCommand } from "./clean.ts";
import { pickField, takeGet } from "./cli-get.ts";
import { cutError, takeCut } from "./cmd-line.ts";
import { configCommand } from "./config.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	type Context,
	envelopeSchema,
	type LiveResult,
	toEnvelope,
	UsageError,
} from "./contract.ts";
import { crossCommand } from "./cross.ts";
import { decideCommand } from "./decide.ts";
import { doctorCommand } from "./doctor.ts";
import { evidenceCommand } from "./evidence.ts";
import { factsSweepCommand } from "./facts-sweep.ts";
import { fixPacketCommand } from "./fix-packet.ts";
import { glossaryCommand } from "./glossary.ts";
import { importMapCommand } from "./import-map.ts";
import { initCommand } from "./init.ts";
import { lessonsCommand } from "./lessons.ts";
import { mapCommand } from "./map.ts";
import { helpCommand, ODIN_USAGE, versionCommand } from "./meta.ts";
import { migrationsCommand } from "./migrations.ts";
import { nextCommand } from "./next.ts";
import { nightCommand } from "./night.ts";
import { overlapCommand } from "./overlap.ts";
import { packetCommand } from "./packet.ts";
import { preflightCommand } from "./preflight.ts";
import { preserveCommand } from "./preserve.ts";
import { proofCommand } from "./proof-show.ts";
import { BROKEN as QUEUE_BROKEN, queueCommand } from "./queue-command.ts";
import { ratchetCommand } from "./ratchet.ts";
import { reproveRedCommand } from "./reprove-red.ts";
import { runCommand } from "./run.ts";
import { scanCommand } from "./scan.ts";
import { seamFitCommand } from "./seam-fit.ts";
import { statsCommand } from "./stats.ts";
import { statusCommand } from "./status.ts";
import { suiteProofCommand } from "./suite-proof.ts";
import { surfaceCommand } from "./surface.ts";

const HELP = helpCommand(() => COMMANDS);

const COMMANDS: readonly Command[] = [
	HELP,
	versionCommand,
	approveCommand,
	acceptCommand,
	preflightCommand,
	reproveRedCommand,
	proofCommand,
	preserveCommand,
	packetCommand,
	fixPacketCommand,
	glossaryCommand,
	doctorCommand,
	statsCommand,
	statusCommand,
	nextCommand,
	nightCommand,
	runCommand,
	overlapCommand,
	queueCommand,
	suiteProofCommand,
	scanCommand,
	seamFitCommand,
	crossCommand,
	evidenceCommand,
	decideCommand,
	mapCommand,
	importMapCommand,
	boardCommand,
	configCommand,
	initCommand,
	cleanCommand,
	surfaceCommand,
	ratchetCommand,
	migrationsCommand,
	lessonsCommand,
	factsSweepCommand,
];

const ALIASES: { readonly [flag: string]: string } = {
	"--help": "help",
	"-h": "help",
	"--version": "version",
};

const HELP_FLAGS = new Set(["--help", "-h"]);

/** The command `name` (or its alias) names, or undefined. */
const lookup = (name: string): Command | undefined =>
	COMMANDS.find((command) => command.name === (ALIASES[name] ?? name));

const DISPATCHER = { name: "odin", judges: false } as const;

/** An envelope's ExitCode, or any code of the program a live command ran. */
export type CliOutput = { readonly text: string; readonly exitCode: number };

const json = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** The broken output of the dispatcher itself, before a command is known. */
const dispatchBroken = (message: string): CliOutput => {
	const { envelope, exitCode } = toEnvelope(
		DISPATCHER,
		brokenResult(new UsageError(message), ODIN_USAGE),
	);
	return { text: json(envelope), exitCode };
};

/** The printed output of `result`: its readable `text` when `allowText` and the final
    envelope is ok, else the envelope as JSON (always JSON under `--get`). */
const outputOf = (
	command: Parameters<typeof toEnvelope>[0],
	result: CommandResult,
	allowText = false,
): CliOutput => {
	const { envelope, exitCode } = toEnvelope(command, result);
	const text =
		allowText && envelope.status === "ok" && result.status === "ok"
			? result.text
			: undefined;
	return { text: text ?? json(envelope), exitCode };
};

/** Run `command` on `args`; anything it throws is its broken envelope. Readable text
    is printed only when `allowText` (no `--get`) and the final envelope is ok, so
    whatever ends broken prints the envelope. */
export const commandOutput = (
	command: Command,
	args: readonly string[],
	context: Context,
	allowText = true,
): CliOutput => {
	const { value, notes } = collectNotes((): CommandResult => {
		try {
			return command.run(args, context);
		} catch (error) {
			return brokenResult(error, command.usage);
		}
	});
	return outputOf(command, withNotes(value, notes), allowText);
};

/** `result` with `notes` (checkout-notes.mjs) after its own diagnostics, none twice. */
const withNotes = (
	result: CommandResult,
	notes: readonly string[],
): CommandResult => {
	const own = result.diagnostics ?? [];
	const left = notes.filter((note) => !own.includes(note));
	return left.length === 0
		? result
		: { ...result, diagnostics: [...own, ...left] };
};

/** The output of a call the dispatcher answers itself, `--schema`, `--help` or `-h`
    as a command's one argument; undefined for any other call. */
const dispatcherOutput = (
	command: Command,
	args: readonly string[],
	context: Context,
): CliOutput | undefined => {
	const [only] = args;
	if (args.length !== 1 || only === undefined) return undefined;
	if (only === "--schema")
		return { text: json(envelopeSchema(command)), exitCode: 0 };
	if (HELP_FLAGS.has(only)) return commandOutput(HELP, [command.name], context);
	return undefined;
};

/** The output of a live command that ended: nothing but its exit code, or the envelope of
    a call whose program did not run to its end. */
const liveOutput = (
	command: Command,
	{ exitCode, result }: LiveResult,
): CliOutput => ({
	text: result === null ? "" : outputOf(command, result).text,
	exitCode,
});

/** The output of `--get field` on `output`: a broken envelope whole, else the field's
    value with the command's exit code, or a broken envelope when it has no such field. */
const picked = (
	command: Command,
	output: CliOutput,
	field: string,
): CliOutput => {
	if (output.exitCode === 2) return output;
	const pick = pickField(JSON.parse(output.text), field);
	if (pick.ok) return { text: pick.text, exitCode: output.exitCode };
	return outputOf(command, {
		status: "broken",
		summary: pick.why,
		diagnostics: [`fields there: ${pick.fields.join(", ") || "none"}`],
	});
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
	const { live } = command;
	if (live !== undefined) {
		const told = dispatcherOutput(command, args, context);
		if (told !== undefined) return told;
		const { value, notes } = collectNotes(() => live(args, context));
		const { exitCode, result } = value;
		return liveOutput(command, {
			exitCode,
			result: result === null ? null : withNotes(result, notes),
		});
	}
	let call: ReturnType<typeof takeGet>;
	try {
		call = takeGet(args);
	} catch (error) {
		return outputOf(command, brokenResult(error, command.usage));
	}
	const output =
		dispatcherOutput(command, call.args, context) ??
		commandOutput(command, call.args, context, call.field === undefined);
	return call.field === undefined
		? output
		: picked(command, output, call.field);
};

/** The broken output of a call that cmd.exe cut (cmd-line.ts), with the exit code that
    its command uses for broken. */
const cutOutput = (name: string | undefined): CliOutput => {
	const command = lookup(name ?? "");
	const { text, exitCode } = outputOf(
		command ?? DISPATCHER,
		brokenResult(cutError()),
	);
	return {
		text,
		exitCode: command === queueCommand ? QUEUE_BROKEN : exitCode,
	};
};

/** The entry point bin/odin calls: canonical cwd, run, print, set the exit code. */
export const main = (argv: readonly string[]): void => {
	let output: CliOutput;
	const told: ((output: CliOutput) => void)[] = [];
	const onEnd = (tell: (output: CliOutput) => void) => void told.push(tell);
	try {
		output = takeCut(process.env)
			? cutOutput(argv[0])
			: runCli(argv, { cwd: useRealCwd(), onEnd });
	} catch (error) {
		const { envelope, exitCode } = toEnvelope(DISPATCHER, brokenResult(error));
		output = { text: json(envelope), exitCode };
	}
	if (output.text !== "") process.stdout.write(output.text);
	process.exitCode = output.exitCode;
	for (const tell of told) tell(output);
};
