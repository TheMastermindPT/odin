// queue-slots.ts: the folder behind `odin queue` (queue.ts): who runs, and who waits. No
// process watches over it, so every file in it must make sense after its writer died.
//
//   waiting/<time>-<pid>-<count>   one empty file per waiting call. Its name is its place
//                                  in the line, and its time is renewed at each look.
//   slot-<n>/<turn>.json           who took the slot's turn: `{ pid, label, folder, since }`
//   slot-<n>/<turn>.run            the pid of the process that runs the command
//                                  (queue-launch.ts), its time renewed every few seconds
//   slot-<n>/<turn>.done           the turn is over
//
// Only the newest turn of a slot counts. Nobody ever deletes it: the next caller makes the
// turn after it, and the system lets one process make that file. So two callers that find
// the same dead holder never both get the slot, and there is no lock that could stay
// behind. A caller that comes with a number that is old by now sees the newer turn and
// gives way.
//
// A turn ended when it is marked done, when no process it names runs any more, or when
// this caller watched it for QUIET_MS without a sign of life. The last one is for a pid
// that the system gave to another process, and for a file nobody can read. The caller
// counts that time by its own looks, so a computer that slept takes no slot away.
//
// This is no use of preserve-lock.ts, which refuses a second run instead of letting it
// wait, and which trusts a pid alone.
//
// Importable: Queue, releaseSlot, startRun, showLife, isHolding, Holder, Turn.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isPidAlive, pidOf } from "./process-alive.ts";

type FilePath = string;
/** The queue's folder, or a slot's. */
type Folder = string;
/** A turn: the path of its files without their endings. */
export type TurnPath = string;

/** Who runs or wants to run: a name for the command, and the folder it runs in. */
type Who = { readonly label: string; readonly folder: string };

/** Who holds a slot, and since when (ISO, "" when that cannot be read). */
export type Holder = Who & { readonly since: string };

/** What one look at the queue gave: the slot's turn, and whose dead turn it replaced; or
    how many calls wait ahead, and who runs. */
export type Turn =
	| { readonly held: TurnPath; readonly tookOver: string | null }
	| {
			readonly held: null;
			readonly ahead: number;
			readonly holders: readonly Holder[];
	  };

const QUIET_MS = 60_000;
/** The most time one look adds: more means that this process itself stood still. */
const MAX_STEP_MS = 5_000;
/** Ended turns that stay, so that a listing made during a deletion still sees one. */
const KEPT_TURNS = 20;

const isCode = (error: unknown, code: string): boolean =>
	(error as NodeJS.ErrnoException | null)?.code === code;

const namesIn = (dir: Folder): readonly string[] => {
	try {
		return readdirSync(dir);
	} catch (error) {
		if (isCode(error, "ENOENT")) return [];
		throw error;
	}
};

/** Makes the new file `path`; false when it is there already. */
const isMade = (path: FilePath, text: string): boolean => {
	try {
		writeFileSync(path, text, { flag: "wx", mode: 0o600 });
		return true;
	} catch (error) {
		if (isCode(error, "EEXIST")) return false;
		throw error;
	}
};

const timeOf = (path: FilePath): number | null =>
	statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null;

type Claim = Holder & { readonly pid: number };

/** A turn's claim; null when it cannot be read (half written, or damaged). */
const claimOf = (held: TurnPath): Claim | null => {
	try {
		const read = JSON.parse(readFileSync(`${held}.json`, "utf-8"));
		const pid = pidOf(read?.pid);
		return pid === null
			? null
			: {
					pid,
					label: String(read.label),
					folder: String(read.folder),
					since: String(read.since),
				};
	} catch {
		return null;
	}
};

const runnerOf = (held: TurnPath): number | null => {
	try {
		return pidOf(Number(readFileSync(`${held}.run`, "utf-8")));
	} catch {
		return null;
	}
};

/** Whether a process of the turn runs; null when its files do not say which ones. The
    claim's own process comes first: queue-launch.ts makes `.run` before it looks whether
    that process is still there, so one of the two always sees the other. */
const hasProcess = (held: TurnPath, claim: Claim | null): boolean | null => {
	if (claim === null) return null;
	if (isPidAlive(claim.pid)) return true;
	if (!existsSync(`${held}.run`)) return false;
	const runner = runnerOf(held);
	return runner === null ? null : isPidAlive(runner);
};

const isDone = (held: TurnPath): boolean => existsSync(`${held}.done`);

/** Ends the turn `held`. */
export const releaseSlot = (held: TurnPath): void =>
	writeFileSync(`${held}.done`, "");

/** Notes this process as the one that runs the command of the turn `held`. */
export const startRun = (held: TurnPath): void =>
	writeFileSync(`${held}.run`, String(process.pid), { mode: 0o600 });

/** The sign of life of the turn `held`. */
export const showLife = (held: TurnPath): void => {
	const now = new Date();
	utimesSync(`${held}.run`, now, now);
};

/** True when `held` is a turn of the queue in `root` that still runs. */
export const isHolding = (root: Folder, held: TurnPath): boolean =>
	resolve(dirname(dirname(held))) === resolve(root) &&
	!isDone(held) &&
	hasProcess(held, claimOf(held)) === true;

/** How long files stay without a change, in time this process was looking. */
class Quiet {
	readonly #now: () => number;
	readonly #seen = new Map<
		string,
		{ readonly mark: number | null; readonly at: number; readonly ms: number }
	>();

	constructor(now: () => number) {
		this.#now = now;
	}

	/** For how long `path` had the same time at every look. */
	of(path: FilePath): number {
		const [mark, at] = [timeOf(path), this.#now()];
		const last = this.#seen.get(path);
		const ms =
			last === undefined || last.mark !== mark
				? 0
				: last.ms + Math.min(at - last.at, MAX_STEP_MS);
		this.#seen.set(path, { mark, at, ms });
		return ms;
	}
}

const UNKNOWN: Holder = { label: "unknown", folder: "unknown", since: "" };

type Slot = {
	readonly dir: Folder;
	/** Who holds it now, or null when it can be taken. */
	readonly holder: Holder | null;
	/** Whose turn ended without a word. */
	readonly dead: string | null;
	readonly nextTurn: number;
};

const newestTurn = (dir: Folder): number =>
	Math.max(0, ...namesIn(dir).map((name) => Number.parseInt(name, 10) || 0));

const dropOldTurns = (dir: Folder, turn: number): void => {
	for (const name of namesIn(dir))
		if (Number.parseInt(name, 10) < turn - KEPT_TURNS)
			rmSync(join(dir, name), { force: true });
};

/** How often this process got in line: two tickets of one process never share a name. */
let joined = 0;

type At = {
	/** The queue's folder, the same one for all who share the slots. */
	readonly root: Folder;
	/** How many may run at once, as this caller sees it. */
	readonly slots: number;
	/** A clock in milliseconds that never goes back. */
	readonly now: () => number;
};

/** The queue as one call sees it: join once, then tryTake until it gives a slot. */
export class Queue {
	readonly #at: At;
	readonly #quiet: Quiet;
	#who: Who = UNKNOWN;

	constructor(at: At) {
		this.#at = at;
		this.#quiet = new Quiet(at.now);
	}

	/** Gets in line; returns the ticket. */
	join(who: Who): FilePath {
		this.#who = who;
		const waiting = join(this.#at.root, "waiting");
		mkdirSync(waiting, { recursive: true, mode: 0o700 });
		const time = String(Date.now()).padStart(15, "0");
		joined += 1;
		const ticket = join(waiting, `${time}-${process.pid}-${joined}`);
		writeFileSync(ticket, "", { mode: 0o600 });
		return ticket;
	}

	/** Gets out of the line. */
	leave(ticket: FilePath): void {
		rmSync(ticket, { force: true });
	}

	/** One look: takes a free slot when nobody waits ahead. */
	tryTake(ticket: FilePath): Turn {
		this.#renew(ticket);
		const ahead = this.#ahead(ticket);
		const slots = this.#slots();
		const holders = slots.flatMap(({ holder }) => holder ?? []);
		const taken =
			ahead === 0 && holders.length < this.#at.slots ? this.#take(slots) : null;
		if (taken === null) return { held: null, ahead, holders };
		this.leave(ticket);
		return taken;
	}

	/** Takes turn `turn` of the slot `dir`; null when another caller has it, or a newer
	    one. */
	claim(dir: Folder, turn: number, who: Who): TurnPath | null {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const held = join(dir, String(turn));
		const since = new Date().toISOString();
		const text = JSON.stringify({ pid: process.pid, ...who, since });
		if (!isMade(`${held}.json`, text)) return null;
		if (newestTurn(dir) > turn) {
			rmSync(`${held}.json`, { force: true });
			return null;
		}
		dropOldTurns(dir, turn);
		return held;
	}

	#take(slots: readonly Slot[]): Turn | null {
		for (const { dir, holder, dead, nextTurn } of slots) {
			const isOurs = this.#numberOf(dir) < this.#at.slots;
			if (holder !== null || !isOurs) continue;
			const held = this.claim(dir, nextTurn, this.#who);
			if (held !== null) return { held, tookOver: dead };
		}
		return null;
	}

	/** Shows that this call still waits. A failure costs at most its place in the line. */
	#renew(ticket: FilePath): void {
		try {
			writeFileSync(ticket, "", { mode: 0o600 });
		} catch {
			/* the next look renews it */
		}
	}

	/** How many calls that still wait came before `ticket`; those that died are removed. */
	#ahead(ticket: FilePath): number {
		const dir = dirname(ticket);
		const before = namesIn(dir).filter((name) => name < basename(ticket));
		return before.filter((name) => this.#isWaiting(join(dir, name))).length;
	}

	#isWaiting(ticket: FilePath): boolean {
		const pid = pidOf(Number(basename(ticket).split("-")[1]));
		if (pid === null || !isPidAlive(pid)) {
			rmSync(ticket, { force: true });
			return false;
		}
		const time = timeOf(ticket);
		return time !== null && Math.abs(Date.now() - time) < QUIET_MS;
	}

	#numberOf(dir: Folder): number {
		return Number(basename(dir).slice("slot-".length));
	}

	/** This caller's slots, and any other that a caller with more slots made. */
	#slots(): readonly Slot[] {
		const { root, slots } = this.#at;
		const own = Array.from({ length: slots }, (_, n) => `slot-${n}`);
		const there = namesIn(root).filter((name) => /^slot-\d+$/.test(name));
		return [...new Set([...own, ...there])].map((name) =>
			this.#slot(join(root, name)),
		);
	}

	#slot(dir: Folder): Slot {
		const turn = newestTurn(dir);
		const free = { dir, holder: null, dead: null, nextTurn: turn + 1 };
		const held = join(dir, String(turn));
		if (turn === 0 || isDone(held)) return free;
		const claim = claimOf(held);
		const holder = claim ?? UNKNOWN;
		return this.#isOver(held, claim)
			? { ...free, dead: holder.label }
			: { ...free, holder };
	}

	#isOver(held: TurnPath, claim: Claim | null): boolean {
		const quiet = this.#quiet.of(`${held}.run`);
		return hasProcess(held, claim) === false || quiet >= QUIET_MS;
	}
}
