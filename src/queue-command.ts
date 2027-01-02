// queue-command.ts: `odin queue [--slots <n>] [--max-wait <minutes>] [--label <text>] --
// <command> [args...]`, which runs a heavy command when its turn comes, so that the agents on one
// computer do not all run a full test suite at once. Every `odin queue` of this user on
// this machine shares one line, whatever the repository (queue-slots.ts). The command gets
// this call's own stdin, stdout and stderr (queue-run.ts).
//
// `odin queue [options] --mutation <base>` runs the project's `mutation.command` instead, on
// the source files that HEAD changes since `<base>` (mutation-run.ts), from the work tree's
// top folder. With nothing to mutate it runs nothing and exits 0, and stdout, else the
// command's own, is an envelope that no program can take for a pass: verdict uncertain and
// `data.state` nothing-to-mutate, as `odin suite-proof` answers when it has no suite.
//
// The number of slots is `--slots`, else ODIN_QUEUE_SLOTS, else 1. It is no key of
// `.odin/config.json`: that file belongs to one repository, the slots to the computer. The
// largest number among all calls that run or wait counts for all of them (queue-slots.ts).
// ODIN_QUEUE_DIR names another folder than `~/.odin-queue/<host>`.
//
// Once a call has its turn, it looks at the computer, and waits a while when there is too
// little free memory or processor (queue-load.ts). It holds its slot meanwhile: the next in
// line would find no more room.
//
// Inside a run of odin the command gets most of the computer (run-load.ts): Stryker and
// mutmut an option for how many workers they use, pytest and Vitest a variable. Outside it
// the command stays as it was given. It always runs below normal priority (queue-launch.ts).
//
// A command that runs inside a slot and calls `odin queue` again runs at once, in the slot
// its caller has (HELD_VARIABLE): waiting for that slot would never end.
//
// `--time-limit` ends a command, with all it started, that runs longer (queue-limit.ts): exit
// 125, and no run on record.
//
// `--short` is for a run of at most 2 minutes, such as a few test files. It waits for no
// heavy run, only for another short one (shortLane in queue-slots.ts), and is ended when it
// takes longer. It keeps the workers of a focused test (run-load.ts): the heavy run beside
// it has the rest. ODIN_QUEUE_SLOTS is for the heavy runs and changes nothing here.
//
// Every run that ends with an exit code is recorded in the repository's full-suite run
// record (suite-log.ts), which `odin suite-proof` reads; a run outside git is not.
//
// The exit code is the command's own (128 + the signal when one ended it). The queue's own
// failures have codes that test runners do not use, an `odin queue: broken: ` line on
// stderr and the broken envelope on stdout:
//   124  it gave up after --max-wait, for its turn or for room; the command did not run
//   125  a wrong call, a command that needs a shell (shell-need.mjs), a queue folder that cannot be used, or a command that was stopped
//        before it could end
//   126  the command is there but cannot start
//   127  there is no such command
//
// Importable: queueCommand, defaultLabel, BROKEN.

import { writeSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { basename } from "node:path";
import { personDir } from "../skills/_shared/person-dir.mjs";
import { wordsProblem } from "../skills/_shared/shell-need.mjs";
import { findCommand } from "../skills/_shared/spawn-tool.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	type LiveResult,
	schema,
	UsageError,
} from "./contract.ts";
import { mutationRun } from "./mutation-run.ts";
import { shortLimitOf, timeLimitOf } from "./queue-limit.ts";
import { type Limits, limitsIn, minutes, waitInSlot } from "./queue-load.ts";
import { type Call, type Ended, HELD_VARIABLE, runThere } from "./queue-run.ts";
import {
	attempt,
	drop,
	type Holder,
	isHolding,
	Queue,
	releaseSlot,
	shortLane,
	type Turn,
} from "./queue-slots.ts";
import { heavyCall } from "./run-load.ts";
import { plain } from "./run-show.ts";
import { sleep } from "./sleep.ts";
import { recordRun, startRun } from "./suite-log.ts";

const USAGE =
	"odin queue [--short | --slots <n>] [--max-wait <minutes>] [--time-limit <minutes>] [--label <text>] (--mutation <base> | -- <command> [args...])";

const GAVE_UP = 124;
export const BROKEN = 125;
const CANNOT_START = 126;
const NOT_FOUND = 127;

const LOOK_MS = 500;
const SAY_MS = 60_000;

/** A failure of the queue, not of the command. */
class QueueFailure extends Error {
	readonly exitCode: number;
	constructor(exitCode: number, message: string) {
		super(message);
		this.exitCode = exitCode;
	}
}

type Wanted = {
	readonly command: Call["command"];
	/** The folder the command runs in. */
	readonly cwd: string;
	/** Whether it waits for other short runs only, and has their limit. */
	readonly isShort: boolean;
	readonly slots: number;
	/** In milliseconds; Infinity without --max-wait. */
	readonly maxWait: number;
	/** How long the command may run (ms); null for as long as it likes (queue-limit.ts). */
	readonly timeLimit: number | null;
	/** The room the computer must have. */
	readonly room: Limits;
	readonly label: string;
};

type At = {
	readonly cwd: string;
	readonly root: string;
	readonly env: NodeJS.ProcessEnv;
	/** A clock in milliseconds that never goes back. */
	readonly now: () => number;
};

/** Not process.stderr: an error there, when the reader is gone, would change the exit code
    of the command. */
const say = (line: string): void =>
	attempt(() => writeSync(2, `odin queue: ${line}\n`));

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The first words of `command`, up to its first option: what follows may be a secret. */
export const defaultLabel = ([
	bin = "",
	...args
]: readonly string[]): string => {
	const option = args.findIndex((arg) => arg.startsWith("-"));
	const words = option === -1 ? args : args.slice(0, option);
	return [basename(bin), ...words.slice(0, 2)].join(" ");
};

const slotsOf = (flag: string | undefined, env: NodeJS.ProcessEnv): number => {
	const [name, text] =
		flag === undefined
			? ["ODIN_QUEUE_SLOTS", env.ODIN_QUEUE_SLOTS || "1"]
			: ["--slots", flag];
	if (!/^[1-9]\d?$/.test(text))
		throw new UsageError(`${name} takes a whole number from 1 to 99: ${text}`);
	return Number(text);
};

const waitOf = (text: string | undefined): number => {
	if (text === undefined) return Number.POSITIVE_INFINITY;
	if (!/^\d+(\.\d+)?$/.test(text))
		throw new UsageError(`--max-wait takes a number of minutes: ${text}`);
	return Number(text) * 60_000;
};

type Asked = {
	readonly words: readonly string[];
	readonly cwd: string;
};

/** A mutation run with nothing to mutate, and the notes that say why. */
class NothingToMutate extends Error {
	readonly notes: readonly string[];
	constructor(notes: readonly string[]) {
		super(notes[0]);
		this.notes = notes;
	}
}
const NOTHING = "nothing-to-mutate";

/** The envelope of a call that had nothing to run: no pass, since nothing was judged. */
const nothingRun = ({ message, notes }: NothingToMutate): CommandResult => ({
	status: "ok",
	exitCode: 0,
	verdict: "uncertain",
	summary: `queue: ${message}`,
	data: { state: NOTHING },
	diagnostics: notes.slice(1),
});

/** The project's mutation command for what HEAD changes since `base`, what it leaves out
    said; throws NothingToMutate when there is nothing. */
const askedMutation = (cwd: string, base: string): Asked => {
	const { root, command, notes } = mutationRun(cwd, base);
	const said = notes.map(plain);
	for (const note of said) say(note);
	if (command === null) throw new NothingToMutate(said);
	return { words: command, cwd: root };
};

/** Throws when `words` need a shell, as `&&` between two commands does: only the first
    would run, and its pass would stand for both. */
const refuseShell = (words: readonly string[]): void => {
	const found = wordsProblem(words);
	if (found !== null)
		throw new UsageError(`word ${found.at + 1} after -- ${found.problem}`);
};

/** What to run: the words after `--` (undefined: no `--`), or the mutation command. */
const askedOf = (
	cwd: string,
	words: readonly string[] | undefined,
	base: string | undefined,
): Asked => {
	if (base !== undefined) {
		if (words !== undefined)
			throw new UsageError(
				"--mutation runs mutation.command: give no command after --",
			);
		return askedMutation(cwd, base);
	}
	if (words === undefined)
		throw new UsageError("missing -- before the command");
	refuseShell(words);
	return { words, cwd };
};

/** The options that say how heavy a run is. */
type Weight = {
	readonly slots?: string;
	readonly "time-limit"?: string;
	readonly mutation?: string;
};

/** The slot and the limit of a short run; throws for a call that is none. */
const shortOf = (values: Weight, { env, cwd }: Pick<At, "env" | "cwd">) => {
	if (values.mutation !== undefined)
		throw new UsageError(
			"--short is no option for a mutation run, which takes longer: leave it out",
		);
	if (slotsOf(values.slots ?? "1", env) > 1)
		throw new UsageError(
			`--short runs one at a time, beside the other runs: leave out --slots ${values.slots}`,
		);
	return {
		isShort: true,
		slots: 1,
		timeLimit: shortLimitOf(values["time-limit"], cwd),
	};
};

/** The call `args` make in `cwd`. */
const parse = (
	args: readonly string[],
	{ env, cwd }: Pick<At, "env" | "cwd">,
): Wanted => {
	const split = args.indexOf("--");
	const { values, positionals } = parseCall(
		split === -1 ? args : args.slice(0, split),
		{
			short: { type: "boolean" },
			slots: { type: "string" },
			"max-wait": { type: "string" },
			"time-limit": { type: "string" },
			label: { type: "string" },
			mutation: { type: "string" },
		},
	);
	const limits = {
		...(values.short
			? shortOf(values, { env, cwd })
			: {
					isShort: false,
					slots: slotsOf(values.slots, env),
					timeLimit: timeLimitOf(values["time-limit"], cwd),
				}),
		maxWait: waitOf(values["max-wait"]),
		room: limitsIn(env),
	};
	const words = split === -1 ? undefined : args.slice(split + 1);
	const asked = askedOf(cwd, words, values.mutation);
	requirePositionals(positionals, 0, "nothing");
	const [bin, ...rest] = asked.words;
	if (!bin) throw new UsageError("missing the command after --");
	const label =
		plain(values.label ?? "") || plain(defaultLabel([bin, ...rest]));
	return { command: [bin, ...rest], cwd: asked.cwd, ...limits, label };
};

/** `"label" in folder since 14:02 (12 min)`. */
const holderText = ({ label, folder, since }: Holder): string => {
	const at = new Date(since);
	const time = Number.isNaN(at.getTime())
		? ""
		: ` since ${at.toTimeString().slice(0, 5)} (${minutes(Date.now() - at.getTime())})`;
	return `"${plain(label)}" in ${plain(folder)}${time}`;
};

type Waiting = Extract<Turn, { held: null }>;

/** Who runs, and how many come first. */
const waitText = ({ holders, ahead }: Waiting): string => {
	const running = holders.map(holderText);
	const before = ahead > 0 ? [`${ahead} more in the line before this one`] : [];
	const parts = [...running, ...before];
	return parts.length === 0 ? "another call took the slot" : parts.join("; ");
};

/** The turn this call is part of already, when a command in the queue calls again. */
const outerTurn = ({ root, env }: At): string | null => {
	const held = env[HELD_VARIABLE];
	return held && isHolding(root, held) ? held : null;
};

/** Looks again and again until the slot is free; says who has it, once a minute. */
const waitForTurn = (
	at: At,
	{ maxWait }: Wanted,
	look: () => Turn,
): Extract<Turn, { held: string }> => {
	const start = at.now();
	let saidAt: number | null = null;
	for (;;) {
		const turn = look();
		const now = at.now();
		const waited = now - start;
		if (turn.held !== null) {
			if (saidAt !== null) say(`started after ${minutes(waited)}`);
			return turn;
		}
		if (saidAt === null || now - saidAt >= SAY_MS) {
			say(`waiting: ${waitText(turn)}`);
			saidAt = now;
		}
		if (waited >= maxWait)
			throw new QueueFailure(
				GAVE_UP,
				`gave up after --max-wait; the command did not run. Before it: ${waitText(turn)}`,
			);
		sleep(Math.min(LOOK_MS, maxWait - waited));
	}
};

/** A turn of the queue that was taken. */
type Taken = Extract<Turn, { held: string }>;

const takeTurn = (at: At, wanted: Wanted): Taken => {
	const { cwd } = at;
	const root = wanted.isShort ? shortLane(at.root) : at.root;
	try {
		const queue = new Queue({ root, slots: wanted.slots });
		const ticket = queue.join({ label: wanted.label, folder: cwd });
		try {
			const taken = waitForTurn(at, wanted, () => queue.tryTake(ticket));
			const { tookOver } = taken;
			if (tookOver !== null) say(`took over the slot: ${plain(tookOver)}`);
			return taken;
		} finally {
			drop(ticket);
		}
	} catch (error) {
		if (error instanceof QueueFailure) throw error;
		throw new QueueFailure(
			BROKEN,
			`cannot use the queue folder ${root}: ${messageOf(error)}; the command did not run. ODIN_QUEUE_DIR names another folder`,
		);
	}
};

/** When a call got in line, on its own clock and in ms since 1970. */
type Joined = { readonly since: number; readonly joined: number };

/** Waits until the computer has room for the turn `held`; whether the command starts
    without it. */
const isWithoutRoom = (
	{ now, root, env }: At,
	{ room: limits, maxWait }: Wanted,
	{ held, ...line }: Joined & Pick<Taken, "held">,
): boolean => {
	const room = waitInSlot(
		{ root, held, env },
		{ limits, maxWait, ...line },
		{ now, sleep, say },
	);
	if (room.kind === "gave-up")
		throw new QueueFailure(
			GAVE_UP,
			`gave up after --max-wait; the command did not run. It waited for ${room.why}`,
		);
	return room.kind === "small";
};

/** The exit code for how the command ended; its own failure is said to be its own. */
const codeOf = (ended: Ended, [bin]: Call["command"]): number => {
	if (ended.kind === "stopped")
		throw new QueueFailure(
			BROKEN,
			`${ended.message}; the command did not come to its end`,
		);
	if (ended.kind === "not-started")
		throw new QueueFailure(
			CANNOT_START,
			`cannot start ${plain(bin)}: ${ended.message}`,
		);
	const { code, signal } = ended;
	if (signal !== null) {
		const exit = 128 + osConstants.signals[signal];
		say(`the command itself was ended by ${signal} (exit ${exit})`);
		return exit;
	}
	if (code === null)
		throw new QueueFailure(BROKEN, "the command ended without an exit code");
	if (code !== 0) say(`the command itself ended with exit ${code}`);
	return code;
};

/** What runs: the command, and how long it may. */
type Work = Pick<Call, "command" | "timeLimit" | "isShort">;

const runCommand = (at: At, held: string | null, work: Work) => {
	try {
		return runThere({ ...at, held, ...work });
	} catch (error) {
		throw new QueueFailure(
			BROKEN,
			`cannot run a command from ${at.root}: ${messageOf(error)}`,
		);
	}
};

/** Runs the command and records how it ended (suite-log.ts): its exit code. */
const runRecorded = (at: At, held: string | null, work: Work): number => {
	const { command } = work;
	const start = startRun(at.cwd);
	const exit = codeOf(runCommand(at, held, work), command);
	const problem = recordRun(start, { cwd: at.cwd, command, exit });
	if (problem !== null) say(problem);
	return exit;
};

/** The command and environment with its share of the computer. A short run has that of a
    focused test already, and gets less only when there is no room (`isSmall`). */
const sharedCall = (
	{ env }: At,
	{ command, cwd, isShort }: Wanted,
	taken: Taken | null,
	isSmall: boolean,
): Pick<Call, "command"> & Pick<At, "env"> => {
	if (isShort && !isSmall) return { command, env };
	const slots = taken?.slots ?? 1;
	const place = { cwd, slots, isInner: taken === null, isSmall };
	const { problem, ...call } = heavyCall({ command, env }, place);
	if (problem !== undefined) say(problem);
	return call;
};

const runInTurn = (at: At, wanted: Wanted): number => {
	const [bin] = wanted.command;
	if (findCommand(bin, at) === "")
		throw new QueueFailure(
			NOT_FOUND,
			`no such command: ${plain(bin)} (only a program is started, no shell word)`,
		);
	// Its share of the computer is counted when it starts, not when it joins the line, and
	// by the slots that count for all by then.
	const start = (taken: Taken | null, isSmall: boolean): number => {
		const { timeLimit, isShort } = wanted;
		const { command, env } = sharedCall(at, wanted, taken, isSmall);
		const work = { command, timeLimit, isShort };
		return runRecorded({ ...at, env }, taken?.held ?? null, work);
	};
	if (outerTurn(at) !== null) return start(null, false);
	const line = { since: at.now(), joined: Date.now() };
	const taken = takeTurn(at, wanted);
	try {
		const { held } = taken;
		return start(taken, isWithoutRoom(at, wanted, { held, ...line }));
	} finally {
		// The slot is free without this too, once this process ended.
		attempt(() => releaseSlot(taken.held));
	}
};

const runQueue = (
	args: readonly string[],
	cwd: string,
	now: () => number,
): LiveResult => {
	const { env } = process;
	try {
		const wanted = parse(args, { env, cwd });
		const at = { cwd: wanted.cwd, env, now, root: personDir(env, cwd) };
		return { exitCode: runInTurn(at, wanted), result: null };
	} catch (error) {
		if (error instanceof NothingToMutate)
			return { exitCode: 0, result: nothingRun(error) };
		const exitCode = error instanceof QueueFailure ? error.exitCode : BROKEN;
		say(`broken: ${messageOf(error)}`);
		return { exitCode, result: brokenResult(error, USAGE) };
	}
};

export const queueCommand: Command = {
	name: "queue",
	summary:
		"Run a heavy command (a full test suite, a mutation run, a build) when no other odin queue on this machine runs one; with --short, a run of at most 2 minutes (a few test files, never a suite, a mutation run or a build) passes the heavy ones and is ended when it takes longer. Exits with the command's own code, or 124 to 127 when the queue failed.",
	usage: USAGE,
	judges: true,
	dataSchema: schema.object({ state: schema.constant(NOTHING) }),
	run: () => {
		throw new Error("odin queue runs only from the command line");
	},
	live: (args, { cwd, now = () => performance.now() }) =>
		runQueue(args, cwd, now),
};
