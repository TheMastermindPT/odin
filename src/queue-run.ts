// queue-run.ts: runs the command of `odin queue` (queue.ts) and says how it ended.
//
// The command runs under a small process of its own, queue-launch.ts, which ends the
// command's whole tree when this process is gone, however it went. So this process can
// simply wait, and needs no signal handler. On Windows a cmd.exe stands between the two:
// Node ends a direct child at once when it is killed itself, and the launcher must live
// long enough to end the tree.
//
// The launcher gets the call from a file, not from its arguments, which cmd.exe would
// read. It leaves how the command ended in a second file: its exit code alone could not
// tell a command that failed from a launcher that did. Both files are deleted here.
//
// Importable: runThere, Call, Ended, HELD_VARIABLE.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchThroughCmd } from "../skills/_shared/spawn-tool.mjs";
import type { TurnPath } from "./queue-slots.ts";

/** Names the turn a command runs in, for an `odin queue` inside it. */
export const HELD_VARIABLE = "ODIN_QUEUE_HELD";

/** What the launcher is asked to do. */
export type Call = {
	/** The pid of the `odin queue` that asks. */
	readonly owner: number;
	/** The turn the command runs in; null when it runs inside another one's. */
	readonly held: TurnPath | null;
	readonly command: readonly [string, ...string[]];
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
	readonly cwd: string;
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

/** Runs `command` in `cwd` on this process's own stdin, stdout and stderr. */
export const runThere = ({ root, cwd, env, held, command }: There): Ended => {
	const calls = join(root, "calls");
	mkdirSync(calls, { recursive: true, mode: 0o700 });
	const id = `${process.pid}-${randomBytes(4).toString("hex")}`;
	const base = join(calls, id);
	const call: Call = { owner: process.pid, held, command };
	try {
		writeFileSync(`${base}.json`, JSON.stringify(call), { mode: 0o600 });
		const { file, args, verbatim } = launchOf(base);
		const run = spawnSync(file, args, {
			cwd,
			env: held === null ? env : { ...env, [HELD_VARIABLE]: held },
			stdio: "inherit",
			windowsHide: true,
			windowsVerbatimArguments: verbatim,
		});
		const how = run.error?.message ?? run.signal ?? `exit ${run.status}`;
		return (
			endedOf(base) ?? {
				kind: "stopped",
				message: `the process that runs the command ended without a result (${how})`,
			}
		);
	} finally {
		for (const end of ["json", "end"])
			rmSync(`${base}.${end}`, { force: true });
	}
};
