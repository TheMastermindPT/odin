// run-hung.ts: whether what a session left running after its turn hangs, for a night that
// would wait for it until the morning (run-watch.ts ends it then). Slow and silent is not
// hung, so a line that is printed is not the only sign of life. Every LOOK_MS the tree of the
// turn's process is looked at (process-tree.ts), and it lives when since the last look
//   its processes used processor time, or one came or went; or
//   an `odin queue` is in it: that one waits behind others, or runs under the limit of its
//   own (`--time-limit`, queue-limit.ts), and neither is for this file to judge.
// It hangs after `limit` without any of these. A server that was left on, or a loop that
// waits for what never comes, shows signs for ever: MOST_MS after the turn it counts as hung
// too, the time with an `odin queue` left out.
// A look is only compared with an earlier one, so nothing is judged at the first; and time
// in which nobody looked, as while the computer slept, does not count.
//
// Importable: Leftover, LookAt.

import { type Tree, treeAt } from "./process-tree.ts";

const MIN_MS = 60_000;
const LOOK_MS = 5 * MIN_MS;
/** A longer time between two calls is one in which this program did not run either. */
const GAP_MS = LOOK_MS;
const MOST_MS = 180 * MIN_MS;
/** What a process that only waits may use between two looks. */
const IDLE_CPU_MS = 3_000;

export type LookAt = (pid: number) => Tree | null;

type Seen = {
	readonly now: number;
	/** The process of the turn. */
	readonly pid: number;
	/** When it printed something last. */
	readonly eventAt: number;
	/** How long it may be without a sign (ms). */
	readonly limit: number;
};

const isAlive = (before: Tree, after: Tree): boolean =>
	after.cpu - before.cpu >= IDLE_CPU_MS ||
	after.pids.join() !== before.pids.join();

const minutes = (ms: number): string => `${Math.round(ms / MIN_MS)} min`;

export class Leftover {
	readonly #lookAt: LookAt;
	#calledAt: number;
	#overAt: number;
	#signAt: number;
	#lookedAt: number;
	#tree: Tree | null = null;

	constructor(now: number, lookAt: LookAt = treeAt) {
		this.#lookAt = lookAt;
		this.#calledAt = now;
		this.#overAt = now;
		this.#signAt = now;
		this.#lookedAt = now;
	}

	/** Notes that the turn is not over at `now`: all counts from then on. */
	restart(now: number): void {
		this.#calledAt = now;
		this.#overAt = now;
		this.#signAt = now;
		this.#lookedAt = now;
		this.#tree = null;
	}

	/** Leaves out the time since the last call when nobody looked in it. */
	#skipGap(now: number): void {
		const gap = now - this.#calledAt;
		this.#calledAt = now;
		if (gap <= GAP_MS) return;
		this.#overAt += gap;
		this.#signAt += gap;
	}

	/** Why it counts as hung at `now`, in words; null while it does not. Ask it often. */
	hung({ now, pid, eventAt, limit }: Seen): string | null {
		if (limit === Number.POSITIVE_INFINITY) return null;
		this.#skipGap(now);
		this.#signAt = Math.max(this.#signAt, eventAt);
		if (now - this.#lookedAt < LOOK_MS) return null;
		this.#lookedAt = now;
		const before = this.#tree;
		this.#tree = this.#lookAt(pid);
		if (this.#tree === null || this.#tree.hasQueue) this.restart(now);
		if (this.#tree === null || before === null) return null;
		if (isAlive(before, this.#tree)) this.#signAt = now;
		return this.#judged(now, limit);
	}

	#judged(now: number, limit: number): string | null {
		if (now - this.#signAt >= limit)
			return `which gave no sign for ${minutes(limit)}`;
		return now - this.#overAt >= MOST_MS
			? `which ran on for ${minutes(MOST_MS)}`
			: null;
	}
}
