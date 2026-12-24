// queue-shortage.ts: how long the calls of `odin queue` have waited by now for a computer
// with too little room (queue-load.ts), kept in `<queue folder>/short.json` as
// `{ since, seen }` (ms): when the first of them met the shortage, and when one saw it
// last. So a line of calls waits once for the same shortage, such as a game, and not each
// call anew. A look that finds room ends it, and so do MEMORY_MS without a word, but not
// for a call that was in line by then: it waited all that time too.
//
// Importable: Shortage.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt, drop } from "./queue-slots.ts";

const MEMORY_MS = 10 * 60_000;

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

	/** Since when it lasts, or null when none does. */
	#since(now: number): number | null {
		try {
			const { since, seen } = JSON.parse(readFileSync(this.#file, "utf-8"));
			const lasts = seen >= this.#joined || now - seen < MEMORY_MS;
			// A clock that was set back must not make the wait longer.
			return Number.isFinite(since) && since <= now && lasts ? since : null;
		} catch {
			return null;
		}
	}

	/** Notes that the shortage is there now; how long it has lasted (ms). */
	note(): number {
		const now = this.#now();
		const since = this.#since(now) ?? now;
		attempt(() => {
			mkdirSync(this.#root, { recursive: true, mode: 0o700 });
			const text = JSON.stringify({ since, seen: now });
			writeFileSync(this.#file, text, { mode: 0o600 });
		});
		return now - since;
	}

	/** There is room. */
	clear(): void {
		drop(this.#file);
	}
}
