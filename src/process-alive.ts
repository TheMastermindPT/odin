// process-alive.ts: the one owner of "does this pid still run?", for the commands that
// leave their pid in a file (preserve-lock.ts, cross-worktree.ts, run-host.ts,
// queue-slots.ts). The system gives a pid out again later, so a yes only says that some
// process has it now.
//
// Importable: pidOf, isPidAlive.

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
