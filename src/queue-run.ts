// queue-run.ts: runs the command of `odin queue` (queue-command.ts) and says how it ended.
//
// The command runs under a small process of its own, queue-launch.ts, which ends the
// command's whole tree when this process is gone, however it went. So this process can
// simply wait, and needs no signal handler. On Windows a cmd.exe stands between the two:
// Node ends a direct child at once when it is killed itself, and the launcher must live
// long enough to end the tree.
//
// The launcher gets the call from a file, not from its arguments, which cmd.exe would
// read. It leaves how the command ended in a second file: its exit code alone could not
// tell a command that failed from a launcher that did. All its files are deleted here.
//
// When somebody kills the launcher or that cmd.exe, this process stops what is left of the
// command before it frees the slot (stopRest). It finds the command by its pid. What it
// cannot find goes on beside the next command: a process whose parent is gone, as under a
// killed .cmd or shell script, or on Windows under a killed launcher.
//
// Importable: runThere, Call, Ended, HELD_VARIABLE.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchThroughCmd } from "../skills/_shared/spawn-tool.mjs";
import { killTreeAt } from "../skills/_shared/spawn-tree.mjs";
import { isPidAlive } from "./process-alive.ts";
import { attempt, drop, type TurnPath } from "./queue-slots.ts";
import { sleep } from "./sleep.ts";

/** Names the turn a command runs in, for an `odin queue` inside it. */
export const HELD_VARIABLE = "ODIN_QUEUE_HELD";

/** What the launcher is asked to do. */
export type Call = {
	/** The pid of the `odin queue` that asks. */
	readonly owner: number;
	/** The turn the command runs in; null when it runs inside another one's. */
	readonly held: TurnPath | null;
	readonly command: readonly [string, ...string[]];
	/** How long the command may run (ms); null for as long as it likes. */
	readonly timeLimit: number | null;
	/** Whether it is a short run, whose limit `--short` sets. Not in the call of an older
	    Odin, whose waiting process starts the launcher that is installed by then. */
	readonly isShort?: boolean;
	/** Where the command runs. */
	readonly cwd: string;
};

/** How the command ended, or why it never ran. */
export type Ended =
	| {
			readonly kind: "ended";
			readonly code: number | null;
			readonly signal: NodeJS.Signals | null;
	  }
	| { readonly kind: "not-started"; readonly message: string }
	/** The launcher was stopped, and the command with it. */
	| { readonly kind: "stopped"; readonly message: string };

type There = Omit<Call, "owner"> & {
	readonly root: string;
	readonly env: NodeJS.ProcessEnv;
};

const LAUNCHER = fileURLToPath(new URL("./queue-launch.ts", import.meta.url));

const launchOf = (base: string) =>
	process.platform === "win32"
		? launchThroughCmd(process.execPath, [LAUNCHER, base])
		: { file: process.execPath, args: [LAUNCHER, base], verbatim: false };

const endedOf = (base: string): Ended | null => {
	try {
		return JSON.parse(readFileSync(`${base}.end`, "utf-8")) as Ended;
	} catch {
		return null;
	}
};

/** How long a launcher gets to stop the command itself. */
const REST_MS = 5_000;

/** Stops what is left of a command whose launcher gave no result. A launcher that still
    runs is doing that already. */
const stopRest = (base: string): void => {
	const pids = readFileSync(`${base}.pids`, "utf-8").split(" ").map(Number);
	const [launcher = 0, child = 0] = pids;
	const end = performance.now() + REST_MS;
	while (isPidAlive(launcher) && performance.now() < end) sleep(50);
	if (isPidAlive(child)) killTreeAt(child);
};

/** Runs `command` in `cwd` on this process's own stdin, stdout and stderr. */
export const runThere = ({ root, env, ...asked }: There): Ended => {
	const { held } = asked;
	const calls = join(root, "calls");
	mkdirSync(calls, { recursive: true, mode: 0o700 });
	const id = `${process.pid}-${randomBytes(4).toString("hex")}`;
	const base = join(calls, id);
	const { command, timeLimit, isShort, cwd } = asked;
	const owner = process.pid;
	const call: Call = { owner, held, command, timeLimit, isShort, cwd };
	try {
		writeFileSync(`${base}.json`, JSON.stringify(call), { mode: 0o600 });
		const { file, args, verbatim } = launchOf(base);
		const run = spawnSync(file, args, {
			// Not `cwd`: the cmd.exe in between cannot work in a network folder.
			cwd: dirname(process.execPath),
			env: held === null ? env : { ...env, [HELD_VARIABLE]: held },
			stdio: "inherit",
			windowsHide: true,
			windowsVerbatimArguments: verbatim,
		});
		const ended = endedOf(base);
		if (ended !== null) return ended;
		attempt(() => stopRest(base));
		const how = run.error?.message ?? run.signal ?? `exit ${run.status}`;
		return {
			kind: "stopped",
			message: `the process that runs the command ended without a result (${how})`,
		};
	} finally {
		for (const end of ["json", "pids", "end"]) drop(`${base}.${end}`);
	}
};
