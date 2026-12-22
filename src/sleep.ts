// sleep.ts: waiting in a command that runs from top to bottom without an event loop.
//
// Importable: sleep, restOrStop.

import { spawnSync } from "node:child_process";

/** Blocks this process for `ms` milliseconds. */
export const sleep = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** How a sleep that Ctrl+C can end went: it rested, Ctrl+C ended it, or it broke. */
export type Rest = "rested" | "interrupted" | { readonly broken: string };

/** The exit codes of a process that Ctrl+C ended on Windows (0xC000013A). */
const CTRL_C_EXITS = [0xc000013a, -1073741510];

/** How the sleep child ended: only SIGINT, or Windows' Ctrl+C code, is Ctrl+C. */
export const restOf = ({
	status,
	signal,
	error,
}: {
	readonly status: number | null;
	readonly signal: string | null;
	readonly error?: Error;
}): Rest => {
	if (error !== undefined) return { broken: error.message };
	if (signal === "SIGINT") return "interrupted";
	if (status !== null && CTRL_C_EXITS.includes(status)) return "interrupted";
	if (signal !== null) return { broken: signal };
	return status === 0 ? "rested" : { broken: `exit ${status}` };
};

/** Sleeps `ms` milliseconds in a child process, which Ctrl+C reaches too: it ends the
    child, not this process, which goes on and can stop as it should. */
export const restOrStop = (ms: number): Rest => {
	const keep = (): void => {};
	process.on("SIGINT", keep);
	try {
		const wait = `setTimeout(() => {}, ${Math.max(0, Math.round(ms))})`;
		return restOf(
			spawnSync(process.execPath, ["-e", wait], {
				stdio: "ignore",
				windowsHide: true,
			}),
		);
	} finally {
		process.off("SIGINT", keep);
	}
};
