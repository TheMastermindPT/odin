// browser-workers.ts: how many Playwright workers a red proof may start on this computer, as
// it is now (playwright-workers.mjs decides whether a command is given a number at all).
// Playwright's own default is half of the processor's threads (os.cpus), whatever the memory:
// six browsers at once on a computer with 12. The number here only ever lowers that:
//   memory   1 GB for each worker: its Node process, a browser and the page of a real app. It
//            is an estimate with a margin, not a measurement. 1 GB more stays free for the
//            app's own server and the developer. The memory that is available now is read
//            (machine-load.ts), so what other programs and runs hold is out of it already;
//   share    inside `odin run` the workers that one test run was given (run-load.ts). They
//            are taken as they are: the features at work were counted when they were set.
// Memory that cannot be measured lowers nothing.
//
// Importable: browserLimit, BrowserLimit.

import { cpus } from "node:os";
import { availableMemory } from "./machine-load.ts";
import { sharesIn } from "./run-share.ts";

const GB = 1024 ** 3;
const EACH = GB;
const KEPT = GB;

/** The workers to start, and the line that says so and why. */
export type BrowserLimit = { readonly workers: number; readonly said: string };

/** The limit for a Playwright run, or null when its own default is not too much. */
export const browserLimit = ({
	env = process.env,
	threads = cpus().length,
	memory = availableMemory,
}: {
	readonly env?: NodeJS.ProcessEnv;
	readonly threads?: number;
	readonly memory?: () => number | null;
} = {}): BrowserLimit | null => {
	const usual = Math.max(1, Math.floor(threads / 2));
	const free = memory();
	const room =
		free === null ? usual : Math.max(1, Math.floor((free - KEPT) / EACH));
	const workers = Math.min(usual, room, ...sharesIn(env).values());
	if (workers === usual) return null;
	const why =
		free !== null && room === workers
			? `${Math.floor((free / GB) * 10) / 10} GB of memory is free`
			: "that is the share of a test run inside odin run";
	return {
		workers,
		said: `ran with ${workers} browser worker${workers === 1 ? "" : "s"}: ${why}; set "workers" in the Playwright config to choose yourself`,
	};
};
