// sleep.ts: waiting in a command that runs from top to bottom without an event loop.
//
// Importable: sleep.

/** Blocks this process for `ms` milliseconds. */
export const sleep = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
