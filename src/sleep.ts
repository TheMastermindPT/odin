// sleep.ts: waiting in a command that runs from top to bottom without an event loop.
//
// Importable: sleep, restOrStop.

import { spawnSync } from "node:child_process";

/** Blocks this process for `ms` milliseconds. */
export const sleep = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Sleeps `ms` milliseconds in a child process, which Ctrl+C reaches too: it ends the
    child, not this process, which goes on and can stop as it should. False when the
    sleep was ended so, or did not work. */
export const restOrStop = (ms: number): boolean => {
	const keep = (): void => {};
	process.on("SIGINT", keep);
	try {
		const wait = `setTimeout(() => {}, ${Math.max(0, Math.round(ms))})`;
		const { status, signal } = spawnSync(process.execPath, ["-e", wait], {
			stdio: "ignore",
			windowsHide: true,
		});
		return status === 0 && signal === null;
	} finally {
		process.off("SIGINT", keep);
	}
};
