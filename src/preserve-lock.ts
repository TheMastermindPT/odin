// preserve-lock.ts: one `odin preserve` run at a time per store (preserve-store.ts),
// and one `odin run` per worktree (run.ts).
// `<store>/lock/` is made with mkdir (atomic) and holds `owner.json` (`{ pid, host,
// started_at }`). A lock whose pid is alive on this host, one owned on another host, or
// one with no readable owner under 60 minutes old means another run is in progress,
// unless the process with that pid started after the lock was taken: the pid was reused,
// as after a restart of the computer. Otherwise it is in progress:
// broken, with that message, never a raw file error. Any other lock is stale: cleared,
// with a diagnostic, and taken. The run releases it when it ends.
// Only the process that made `<store>/lock.clearing/` may delete a stale lock, and it
// looks at the lock again first. So two runs that find the same stale lock never both
// take it: the second would delete the lock the first one just made.
//
// Importable: takeLock, isLockHeld, isLockLeft, rememberStarts.

import {
	lstatSync,
	mkdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { LEFTOVER_MS, type Store } from "./preserve-store.ts";
import { isPidAlive, pidOf, startOf } from "./process-alive.ts";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The pid and host a lock folder's owner.json names, or null when it cannot be
    read (not written yet, or torn). */
const ownerOf = (
	dir: string,
): {
	readonly pid: number;
	readonly host: unknown;
	readonly since: number;
} | null => {
	try {
		const owner = JSON.parse(readFileSync(`${dir}/owner.json`, "utf-8")) as {
			pid?: unknown;
			host?: unknown;
			started_at?: unknown;
		} | null;
		const pid = pidOf(owner?.pid);
		const since = Date.parse(String(owner?.started_at));
		return pid === null ? null : { pid, host: owner?.host, since };
	} catch {
		return null;
	}
};

/** How far the system's start time of a process may be off. */
const START_SLACK_MS = 2_000;

/** How long a start time asked of the system is used again: a wait for a lock looks at
    it every 100 ms, and each question starts a program. */
const START_KEPT_MS = 5_000;

const starts = new Map<
	number,
	{ readonly start: number | null; readonly at: number }
>();

/** The start times asked during `rememberStarts`, kept for all of it. */
let remembered: Map<number, number | null> | null = null;

/** Runs `work`, which looks at many locks, such as `odin run --questions`, asking the
    system for the start of each pid once only. A pid lives on for that short time. */
export const rememberStarts = <T>(work: () => T): T => {
	const outer = remembered;
	remembered = outer ?? new Map();
	try {
		return work();
	} finally {
		remembered = outer;
	}
};

/** The start of `pid` asked less than a few seconds before `now`, or undefined. A clock
    that went back keeps nothing. */
const recentStart = (pid: number, now: number): number | null | undefined => {
	const known = starts.get(pid);
	if (known === undefined) return undefined;
	const age = now - known.at;
	return age >= 0 && age < START_KEPT_MS ? known.start : undefined;
};

/** When the process `pid` started, asked of the system at most every few seconds, or
    once during `rememberStarts`. */
const startAt = (pid: number): number | null => {
	if (remembered?.has(pid)) return remembered.get(pid) ?? null;
	const now = Date.now();
	const recent = recentStart(pid, now);
	const start = recent === undefined ? startOf(pid) : recent;
	if (recent === undefined) starts.set(pid, { start, at: now });
	remembered?.set(pid, start);
	return start;
};

/** Whether the process `pid` runs, and is the one that took the lock at `since`. Asks
    the system for its start, so it is slow; only when the pid is alive. */
const isOwnerAlive = (pid: number, since: number): boolean => {
	if (!isPidAlive(pid)) return false;
	if (Number.isNaN(since)) return true;
	const start = startAt(pid);
	return start === null || start <= since + START_SLACK_MS;
};

/** Who holds a lock folder: its pid (or "unknown") and whether it still runs. An
    owner on another host is taken as running; with no owner, the age decides. */
const holderOf = (
	dir: string,
	now: Date,
): {
	readonly pid: string;
	readonly live: boolean;
	readonly isThere: boolean;
} => {
	const owner = ownerOf(dir);
	if (owner !== null)
		return {
			pid: String(owner.pid),
			live: owner.host !== hostname() || isOwnerAlive(owner.pid, owner.since),
			isThere: true,
		};
	const found = lstatSync(dir, { throwIfNoEntry: false });
	const age = now.getTime() - (found?.mtimeMs ?? 0);
	return {
		pid: "unknown",
		live: age <= LEFTOVER_MS,
		isThere: found !== undefined,
	};
};

/** A lock's folder, and the command that takes it. */
type Lock = { readonly dir: string; readonly name: string };

/** Makes the folder `dir`, one process only; false when it is already there. */
const isMade = ({ dir, name }: Lock): boolean => {
	try {
		mkdirSync(dir);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null)?.code === "EEXIST")
			return false;
		throw new Error(
			`${name}: cannot take the lock ${dir}: ${messageOf(error)}`,
		);
	}
};

/** Makes the lock folder and its owner; false when it is already there. */
const lockMade = (lock: Lock): boolean => {
	if (!isMade(lock)) return false;
	const owner = { pid: process.pid, host: hostname(), started_at: new Date() };
	writeFileSync(`${lock.dir}/owner.json`, `${JSON.stringify(owner)}\n`);
	return true;
};

/** Deletes the lock folder unless its holder runs by now: what it cleared, or null when
    the lock is held. A folder that is gone by now is not deleted: another run may be
    making its own at this moment. */
const clearStale = (
	{ dir, name }: Lock,
	now: Date,
): readonly string[] | null => {
	const clearing = `${dir}.clearing`;
	if (!isMade({ dir: clearing, name }))
		throw new Error(
			`${name}: another ${name} run is clearing a stale lock; run again in a moment. If that goes on, the run that cleared it died: delete ${clearing}`,
		);
	try {
		const holder = holderOf(dir, now);
		if (holder.live) return null;
		if (!holder.isThere) return [];
		rmSync(dir, { recursive: true, force: true });
		return [`${name}: cleared a stale lock of pid ${holder.pid}`];
	} finally {
		rmdirSync(clearing);
	}
};

/** True when a process that still runs holds the store's lock; it changes nothing. */
export const isLockHeld = (store: Pick<Store, "root">, now: Date): boolean =>
	holderOf(`${store.root}/lock`, now).live;

/** True when a process that is gone left the store's lock, since it was stopped from
    outside: one that ends by itself releases it. It changes nothing. */
export const isLockLeft = (store: Pick<Store, "root">, now: Date): boolean => {
	const { live, isThere } = holderOf(`${store.root}/lock`, now);
	return isThere && !live;
};

/** Takes the store's lock for the command `name`, clearing a stale one once: its
    release and the diagnostics; a live holder is thrown broken. */
export const takeLock = (
	store: Pick<Store, "root">,
	now: Date,
	name = "preserve",
): {
	readonly release: () => void;
	readonly diagnostics: readonly string[];
} => {
	const dir = `${store.root}/lock`;
	mkdirSync(store.root, { recursive: true });
	const diagnostics: string[] = [];
	for (let attempt = 0; attempt < 2; attempt++) {
		if (lockMade({ dir, name }))
			return {
				release: () => rmSync(dir, { recursive: true, force: true }),
				diagnostics,
			};
		if (holderOf(dir, now).live) break;
		const cleared = clearStale({ dir, name }, now);
		if (cleared === null) break;
		diagnostics.push(...cleared);
	}
	const holder = holderOf(dir, now);
	throw new Error(
		`${name}: another ${name} run is in progress (pid ${holder.pid}); run again when it ends`,
	);
};
