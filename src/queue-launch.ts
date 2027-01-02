// queue-launch.ts: the process that runs one command for `odin queue`, with the base path
// of the call's files as its argument (queue-run.ts says why it exists). It shares the
// terminal with the command, shows a sign of life for the slot, and passes on how the
// command ended. It runs below normal priority, and so does all that the command starts:
// the programs of the developer go first (run-priority.ts).
//
// It ends the command's whole process tree when
//   - the `odin queue` that asked for it is gone: killed, or its terminal closed. Nobody
//     told the command then, so its tree is stopped at once;
//   - it ran longer than the call allows (queue-limit.ts);
//   - it gets a signal itself. A Ctrl+C or a closed terminal reaches the command too, so
//     the command first gets a moment to end in its own way.
// The slot counts as held as long as this process runs, so the next command starts only
// after the tree is gone.

import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync, writeSync } from "node:fs";
import { type Launch, toolLaunch } from "../skills/_shared/spawn-tool.mjs";
import { killTreeAt } from "../skills/_shared/spawn-tree.mjs";
import { isPidAlive } from "./process-alive.ts";
import type { Call, Ended } from "./queue-run.ts";
import {
	attempt,
	drop,
	releaseSlot,
	showLife,
	startRun,
} from "./queue-slots.ts";
import { stepBack } from "./run-priority.ts";

const LIFE_MS = 5_000;
const OWNER_MS = 250;
const GRACE_MS = 2_000;

const [, , base = ""] = process.argv;
const parent = process.ppid;
const { owner, held, command, timeLimit, isShort, cwd } = JSON.parse(
	readFileSync(`${base}.json`, "utf-8"),
) as Call;
drop(`${base}.json`);

/** The `odin queue` that asked, or the process between it and this one, is gone. */
const isAlone = (): boolean =>
	!isPidAlive(owner) || process.ppid !== parent || !isPidAlive(parent);

const finish = (ended: Ended): void => {
	if (isAlone()) {
		if (held !== null) attempt(() => releaseSlot(held));
	} else writeFileSync(`${base}.end`, JSON.stringify(ended), { mode: 0o600 });
	process.exit(0);
};

const notStarted = (error: unknown): void =>
	finish({
		kind: "not-started",
		message: error instanceof Error ? error.message : String(error),
	});

/** Why the command is being stopped, once it is. */
let stopping: string | null = null;

const killTree = (pid: number): void => {
	const { ok, detail } = killTreeAt(pid);
	if (ok) return;
	const line = `odin queue: the command may still run: ${detail}\n`;
	attempt(() => writeSync(2, line));
};

/** Stops the tree of the command `pid` after `graceMs`, unless it ends before. */
const stop = (pid: number, why: string, graceMs: number): void => {
	if (stopping !== null) return;
	stopping = why;
	setTimeout(() => {
		killTree(pid);
		finish({ kind: "stopped", message: why });
	}, graceMs);
};

/** Stops the command on a signal, or when nobody waits for it any more. */
const guard = (pid: number): void => {
	// What a terminal sends, it sends to the command too.
	for (const signal of ["SIGINT", "SIGHUP"] as const)
		process.on(signal, () => stop(pid, `stopped by ${signal}`, GRACE_MS));
	process.on("SIGTERM", () => stop(pid, "stopped by SIGTERM", 0));
	if (process.platform === "win32")
		process.on("SIGBREAK", () => stop(pid, "stopped by SIGBREAK", GRACE_MS));
	setInterval(() => {
		if (isAlone()) stop(pid, "odin queue was killed", 0);
	}, OWNER_MS);
	if (timeLimit === null) return;
	const over = `it ran longer than its limit of ${timeLimit / 60_000} min`;
	const why = isShort
		? `${over} (--short) and was ended, so it is no short run: run it again without --short`
		: `${over} (--time-limit) and was ended`;
	setTimeout(() => stop(pid, why, 0), timeLimit);
};

/** cmd.exe goes to the Windows folder when it cannot work in its own, and runs the
    command there: a test runner would find no test, and might pass. */
const isLostInCmd = ({ verbatim }: Launch): boolean =>
	verbatim && /^[\\/]{2}/.test(cwd);

const started = ({ file, args, verbatim }: Launch): ChildProcess =>
	spawn(file, [...args], {
		cwd,
		stdio: "inherit",
		windowsHide: true,
		windowsVerbatimArguments: verbatim,
	});

/** Starts the command; its end ends this process. Throws when it cannot be launched. */
const run = ([bin, ...args]: Call["command"]): void => {
	const launch = toolLaunch(bin, args, { cwd });
	if (launch.error !== undefined) throw launch.error;
	if (isLostInCmd(launch))
		throw new Error(
			`it is a script for cmd.exe, which cannot work in the network folder ${cwd}; call the program behind it (node <its script>)`,
		);
	const child = started(launch);
	child.on("error", notStarted);
	child.on("exit", (code, signal) =>
		finish(
			stopping === null
				? { kind: "ended", code, signal }
				: { kind: "stopped", message: stopping },
		),
	);
	const { pid } = child;
	if (pid === undefined) return;
	attempt(() => writeFileSync(`${base}.pids`, `${process.pid} ${pid}`));
	guard(pid);
};

if (held !== null) {
	startRun(held);
	setInterval(() => showLife(held), LIFE_MS);
}
if (isAlone()) process.exit(0);
stepBack();
try {
	run(command);
} catch (error) {
	notStarted(error);
}
