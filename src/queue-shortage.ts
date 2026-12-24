// queue-shortage.ts: how long the calls of `odin queue` have waited by now for a computer
// with too little room (queue-load.ts), kept in `<queue folder>/short.json` as
// `{ since, seen, short }`: when the first of them met the shortage, when one saw it last
// (ms), and what was short. So a line of calls waits once for the same shortage, such as a
// game, and not each call anew. It ends when a look finds room for all that was short: what
// a look could not measure may still be short. MEMORY_MS without a word end it too, but not
// for a call that was in line by then: it waited all that time as well.
//
// Importable: Shortage, Seen.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt, drop } from "./queue-slots.ts";

const MEMORY_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const KINDS = ["memory", "processor"] as const;
type Kind = (typeof KINDS)[number];

/** What a look found of each: true when it is short, false when there is room, null when
    it was not measured. */
export type Seen = { readonly [kind in Kind]: boolean | null };

type Kept = {
	readonly since: number;
	readonly seen: number;
	readonly short: readonly Kind[];
};

/** Whether `time` lies in the day before `now`: a clock may have been set anew. */
const isRecent = (time: unknown, now: number): time is number =>
	typeof time === "number" && time <= now && now - time < DAY_MS;

/** The shortage as the call that got in line at `joined` (ms) meets it. */
export class Shortage {
	readonly #root: string;
	readonly #joined: number;
	readonly #now: () => number;

	constructor(root: string, joined: number, now: () => number = Date.now) {
		this.#root = root;
		this.#joined = joined;
		this.#now = now;
	}

	get #file(): string {
		return join(this.#root, "short.json");
	}

	/** The shortage that lasts; null when none does. */
	#kept(now: number): Kept | null {
		try {
			const read = JSON.parse(readFileSync(this.#file, "utf-8"));
			const { since, seen } = read;
			if (!isRecent(since, now) || !isRecent(seen, now)) return null;
			if (seen < this.#joined && now - seen >= MEMORY_MS) return null;
			const short = KINDS.filter((kind) => read.short.includes(kind));
			return { since, seen, short };
		} catch {
			return null;
		}
	}

	#keep(kept: Kept): void {
		attempt(() => {
			mkdirSync(this.#root, { recursive: true, mode: 0o700 });
			writeFileSync(this.#file, JSON.stringify(kept), { mode: 0o600 });
		});
	}

	/** The shortage without what `found` has room for; null when nothing is left of it. */
	#lasting(found: Seen, now: number): Kept | null {
		const kept = this.#kept(now);
		if (kept === null) return null;
		const short = kept.short.filter((kind) => found[kind] !== false);
		return short.length === 0 ? null : { ...kept, short };
	}

	/** Notes what a look found; how long the shortage has lasted (ms), 0 when nothing is
	    short now. */
	see(found: Seen): number {
		const now = this.#now();
		const old = this.#lasting(found, now);
		const short = KINDS.filter((kind) => found[kind]);
		if (short.length === 0) {
			if (old === null) drop(this.#file);
			else this.#keep(old);
			return 0;
		}
		const { since, short: before } = old ?? { since: now, short: [] };
		const all = [...new Set([...before, ...short])];
		this.#keep({ since, seen: now, short: all });
		return now - since;
	}
}
