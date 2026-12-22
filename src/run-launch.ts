// run-launch.ts: the process behind one turn of a session of `odin run`, with the turn's
// base path as its argument. run-host.ts calls it with `start` before that: it starts
// itself again, detached, and ends at once. So the turn is no descendant of the run, and
// goes on also when a terminal or an agent that closes stops the run's whole process
// tree. Then it reads `<base>.json` (the arguments, the prompt
// and the folder), runs `claude` until that ends, and leaves
//   <base>.jsonl   a first line `odin_start` with its pid, what `claude` printed (one JSON
//                  event a line), and a last line `odin_exit` with how it ended;
//   <base>.err     what `claude` printed on stderr.
// It runs below normal priority, and so does all that `claude` starts: the programs of
// the developer go first (run-load.ts).
// The `.json` is deleted once it is read. The `.jsonl` must be new: the same turn never
// runs twice, and one that was given up (run-host.ts claim) never runs. No last line means this
// process was killed, which run-watch.ts tells by the pid.

import { spawn } from "node:child_process";
import { openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { constants, getPriority, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";

const [, , first = "", second = ""] = process.argv;

const startAgain = (base: string): void => {
	const self = fileURLToPath(import.meta.url);
	spawn(process.execPath, [self, base], {
		detached: true,
		stdio: "ignore",
		windowsHide: true,
	}).unref();
};

/** Lowers this process, and with it what it starts. Never raises it: Linux refuses that.
    A failure here must not cost the turn. */
const stepBack = (): void => {
	try {
		const { PRIORITY_BELOW_NORMAL: below } = constants.priority;
		if (getPriority() < below) setPriority(below);
	} catch {
		// The session works at the priority it has.
	}
};

const runTurn = (base: string): void => {
	const { args, prompt, cwd } = JSON.parse(
		readFileSync(`${base}.json`, "utf-8"),
	) as { args: string[]; prompt: string; cwd: string };

	stepBack();
	const out = openSync(`${base}.jsonl`, "ax", 0o600);
	const err = openSync(`${base}.err`, "a", 0o600);
	rmSync(`${base}.json`);
	writeSync(
		out,
		`${JSON.stringify({ type: "odin_start", pid: process.pid })}\n`,
	);
	const run = spawnToolSync("claude", args, {
		cwd,
		env: process.env,
		encoding: "utf-8",
		input: prompt,
		stdio: ["pipe", out, err],
		windowsHide: true,
	});
	const { code, message } = (run.error ?? {}) as NodeJS.ErrnoException;
	// The line feed first: `claude` may have been cut off in the middle of a line.
	writeSync(
		out,
		`\n${JSON.stringify({ type: "odin_exit", status: run.status, signal: run.signal, code, message })}\n`,
	);
};

if (first === "start") startAgain(second);
else runTurn(first);
