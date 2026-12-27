// process-alive.ts: the one owner of "does this pid still run?", for the commands that
// leave their pid in a file (preserve-lock.ts, cross-worktree.ts, run-host.ts,
// queue-slots.ts). The system gives a pid out again later, so a yes only says that some
// process has it now; startOf tells which one, at the price of starting a program.
//
// Importable: pidOf, isPidAlive, startOf, ranAt.

import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** `value`, read from such a file, when it can be a pid; else null. */
export const pidOf = (value: unknown): number | null =>
	Number.isInteger(value) && (value as number) > 0 ? (value as number) : null;

/** True when `pid` answers signal 0; EPERM (another user's process) is alive. */
export const isPidAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException | null)?.code === "EPERM";
	}
};

/** The program, by its full path, that prints the start time of `pid`. */
const startQuery = (pid: number): readonly [string, readonly string[]] =>
	process.platform === "win32"
		? [
				join(
					process.env.SystemRoot || "C:\\Windows",
					"System32/WindowsPowerShell/v1.0/powershell.exe",
				),
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`,
				],
			]
		: ["/bin/ps", ["-o", "lstart=", "-p", String(pid)]];

/** When the process `pid` started (ms since 1970); null when the system does not say. */
export const startOf = (pid: number): number | null => {
	const [file, args] = startQuery(pid);
	const { stdout } = spawnSync(file, args, {
		encoding: "utf-8",
		env: { ...process.env, LC_ALL: "C" },
		timeout: 10_000,
		windowsHide: true,
	});
	const start = Date.parse((stdout ?? "").trim());
	return Number.isNaN(start) ? null : start;
};

/** How far the system's start time of a process may be off. */
const START_SLACK_MS = 2_000;

/** Whether the process that has `pid` now ran at `time` (ms) already, so that it is the one
    that was meant then; null when nobody can tell. */
export const ranAt = (pid: number, time: number): boolean | null => {
	if (!isPidAlive(pid)) return false;
	const start = startOf(pid);
	if (start === null || Number.isNaN(time)) return null;
	return start <= time + START_SLACK_MS;
};
