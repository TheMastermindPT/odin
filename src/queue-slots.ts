// queue-slots.ts: the folder behind `odin queue` (queue-command.ts): who runs, who waits. No
// process watches over it, so every file in it must make sense after its writer died.
//
//   waiting/<time>-<pid>-<count>   one file per waiting call, with the number of slots it
//                                  asked for. Its name is its place in the line, and its
//                                  time is renewed at each look.
//   slot-<n>/<turn>.json           who took the slot's turn: `{ pid, label, folder, slots,
//                                  since }`
//   slot-<n>/<turn>.run            the pid of the process that runs the command
//                                  (queue-launch.ts), its time renewed every few seconds
//   slot-<n>/<turn>.done           the turn is over
//   short.json                     how long calls waited for room by now (queue-shortage.ts)
//   short/                         a second queue with the same files and one slot, for
//                                  `odin queue --short`
//
// The short runs have a folder of their own, and no mark in the files above, because every
// Odin on the computer shares those: an older one would count a short run as a heavy one
// and wait for it. Of the folders in here an older one reads `waiting` and `slot-<n>` only.
//
// Only the newest turn of a slot counts. Nobody ever deletes it: the next caller makes the
// turn after it, and the system lets one process make that file. So two callers that find
// the same dead holder never both get the slot, and there is no lock that could stay
// behind. A caller that comes with a number that is old by now sees the newer turn and
// gives way.
//
// All who run or wait share one number of slots: the largest that any of them asked for. A
// call that asked for one, first in line, would else wait for an empty queue while the
// slots beside it stay unused, and be joined by the others as soon as it runs. The order
// of the line holds for everyone. A file without a number, of an older Odin, asks for one.
//
// A turn ended when it is marked done, or when no process it names runs any more. After
// QUIET_MS without a sign of life the system is asked when the process with that pid
// started: later than the turn's last sign means that the pid went to another process. A
// launcher that only stands still keeps its turn. When nobody can tell, the turn counts as
// over: two commands at once cost speed, a slot nobody frees would cost everything.
//
// This is no use of preserve-lock.ts, which refuses a second run instead of letting it
// wait, and which trusts a pid alone.
//
// Importable: Queue, releaseSlot, startRun, showLife, shortLane, laneOf, isHolding,
// runsBeside, attempt, drop, Holder, Turn, TurnPath.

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
import { isPidAlive, pidOf, ranAt } from "./process-alive.ts";

type FilePath = string;
/** The queue's folder, or a slot's. */
type Folder = string;
/** A turn: the path of its files without their endings. */
export type TurnPath = string;

/** Who runs or wants to run: a name for the command, and the folder it runs in. */
type Who = { readonly label: string; readonly folder: string };

/** Who holds a slot, and since when (ISO, "" when that cannot be read). */
export type Holder = Who & { readonly since: string };

/** What one look at the queue gave: the slot's turn, how many may run at once by now
    (`slots`), and what became of the turn before it when that ended without a word; or how
    many calls wait ahead, and who runs. */
export type Turn =
	| {
			readonly held: TurnPath;
			readonly slots: number;
			readonly tookOver: string | null;
	  }
	| {
			readonly held: null;
			readonly ahead: number;
			readonly holders: readonly Holder[];
	  };

/** The folder of a slot. */
const SLOT = /^slot-\d+$/;
const QUIET_MS = 60_000;
/** Ended turns that stay, so that a listing made during a deletion still sees one. */
const KEPT_TURNS = 20;

/** Tries `act`, when its failure costs at most a moment or a line of text. */
export const attempt = (act: () => void): void => {
	try {
		act();
	} catch {
		/* the caller goes on without it */
	}
};

/** Deletes the file `path` if it can: on Windows another process may be doing the same. */
export const drop = (path: FilePath): void =>
	attempt(() => rmSync(path, { force: true }));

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

/** When `path` was last changed; null when it is gone or just going. */
const timeOf = (path: FilePath): number | null => {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return null;
	}
};

const isFresh = (time: number): boolean =>
	Math.abs(Date.now() - time) < QUIET_MS;

/** How many slots a file says that its call asked for; 1 when it does not say. */
const slotsIn = (value: unknown): number => {
	const count = Number(value);
	return Number.isSafeInteger(count) && count > 0 ? count : 1;
};

/** How many slots the call of a waiting file asked for. */
const askedBy = (ticket: FilePath): number => {
	try {
		return slotsIn(readFileSync(ticket, "utf-8"));
	} catch {
		return 1;
	}
};

type Claim = Holder & { readonly pid: number; readonly slots: number };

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
					slots: slotsIn(read.slots),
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

/** The file whose time is the turn's last sign of life. */
const signOf = (held: TurnPath): FilePath =>
	existsSync(`${held}.run`) ? `${held}.run` : `${held}.json`;

/** Gives a sign of life for the turn `held`. */
export const showLife = (held: TurnPath): void =>
	attempt(() => {
		const now = new Date();
		utimesSync(signOf(held), now, now);
	});

/** Whether a process of the silent turn `held` is still the one that its files mean;
    null when nobody can tell. */
const isStillItself = (held: TurnPath, claim: Claim): boolean | null => {
	const isOwner = ranAt(claim.pid, Date.parse(claim.since));
	const runner = runnerOf(held);
	if (isOwner === true || runner === null) return isOwner;
	const isRunner = ranAt(runner, timeOf(signOf(held)) ?? 0);
	return isRunner === false ? isOwner : isRunner;
};

/** Whether the turn `held` still runs; null when nobody can tell after a long silence. */
const isRunning = (held: TurnPath, claim: Claim | null): boolean | null => {
	const runs = hasProcess(held, claim);
	if (runs === false || isFresh(timeOf(signOf(held)) ?? Date.now()))
		return runs !== false;
	const isSame = claim === null ? null : isStillItself(held, claim);
	// So that the others who wait need not ask the system too.
	if (isSame) showLife(held);
	return isSame;
};

const UNKNOWN: Holder = { label: "unknown", folder: "unknown", since: "" };

type Slot = {
	readonly dir: Folder;
	/** Who holds it now, or null when it can be taken. */
	readonly holder: Holder | null;
	/** How many slots its holder asked for; 1 when it has none. */
	readonly asked: number;
	/** What became of a turn that ended without a word. */
	readonly dead: string | null;
	readonly nextTurn: number;
};

const newestTurn = (dir: Folder): number =>
	Math.max(0, ...namesIn(dir).map((name) => Number.parseInt(name, 10) || 0));

const dropOldTurns = (dir: Folder, turn: number): void => {
	for (const name of namesIn(dir))
		if (Number.parseInt(name, 10) < turn - KEPT_TURNS) drop(join(dir, name));
};

/** The folder of the short runs in the queue of `root`. */
export const shortLane = (root: Folder): Folder => join(root, "short");

/** The folder whose line gave the turn `held`: the queue's own, or that of the short runs. */
export const laneOf = (held: TurnPath): Folder => dirname(dirname(held));

/** True when `held` is the newest turn of a slot of the queue in `root`, short runs
    included, and runs. */
export const isHolding = (root: Folder, held: TurnPath): boolean =>
	[root, shortLane(root)].some(
		(lane) => resolve(laneOf(held)) === resolve(lane),
	) &&
	newestTurn(dirname(held)) === Number(basename(held)) &&
	!isDone(held) &&
	hasProcess(held, claimOf(held)) === true;

/** Whether the command of another turn than `held` runs in the queue of `root` now, a
    short run included. */
export const runsBeside = (root: Folder, held: TurnPath): boolean =>
	[root, shortLane(root)]
		.flatMap((lane) => namesIn(lane).map((name) => join(lane, name)))
		.filter((dir) => SLOT.test(basename(dir)))
		.map((dir) => join(dir, String(newestTurn(dir))))
		.some(
			(other) =>
				resolve(other) !== resolve(held) &&
				existsSync(`${other}.run`) &&
				!isDone(other) &&
				hasProcess(other, claimOf(other)) === true,
		);

/** How often this process got in line: two tickets of one process never share a name. */
let joined = 0;

type At = {
	/** The queue's folder, the same one for all who share the slots. */
	readonly root: Folder;
	/** How many may run at once, as this caller asks for it. */
	readonly slots: number;
};

/** The others in line: how many came before, and the most slots that one asked for. */
type Line = { readonly ahead: number; readonly asked: number };

/** The queue as one call sees it: join once, then tryTake until it gives a slot. */
export class Queue {
	readonly #at: At;
	#who: Who = UNKNOWN;

	constructor(at: At) {
		this.#at = at;
	}

	/** Gets in line; returns the ticket. */
	join(who: Who): FilePath {
		this.#who = who;
		const waiting = join(this.#at.root, "waiting");
		mkdirSync(waiting, { recursive: true, mode: 0o700 });
		const time = String(Date.now()).padStart(15, "0");
		joined += 1;
		const ticket = join(waiting, `${time}-${process.pid}-${joined}`);
		writeFileSync(ticket, String(this.#at.slots), { mode: 0o600 });
		return ticket;
	}

	/** One look: takes a free slot when nobody waits ahead, and gets out of the line. */
	tryTake(ticket: FilePath): Turn {
		// Shows that this call still waits; a failure costs at most its place in the line.
		attempt(() =>
			writeFileSync(ticket, String(this.#at.slots), { mode: 0o600 }),
		);
		const { ahead, asked } = this.#line(ticket);
		const slots = this.#slots();
		const holders = slots.flatMap(({ holder }) => holder ?? []);
		const count = Math.max(
			this.#at.slots,
			asked,
			...slots.map((slot) => slot.asked),
		);
		const taken =
			ahead === 0 && holders.length < count ? this.#take(count) : null;
		if (taken === null) return { held: null, ahead, holders };
		drop(ticket);
		return taken;
	}

	/** Takes turn `turn` of the slot `dir`; null when another caller has it, or a newer
	    one. */
	claim(dir: Folder, turn: number, who: Who): TurnPath | null {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const held = join(dir, String(turn));
		const since = new Date().toISOString();
		const { slots } = this.#at;
		const text = JSON.stringify({ pid: process.pid, ...who, slots, since });
		if (!isMade(`${held}.json`, text)) return null;
		if (newestTurn(dir) > turn) {
			drop(`${held}.json`);
			return null;
		}
		dropOldTurns(dir, turn);
		return held;
	}

	/** Takes a free one of the first `count` slots; null when others were faster. */
	#take(count: number): Turn | null {
		for (let n = 0; n < count; n += 1) {
			const { dir, holder, dead, nextTurn } = this.#slot(`slot-${n}`);
			if (holder !== null) continue;
			const held = this.claim(dir, nextTurn, this.#who);
			if (held !== null) return { held, slots: count, tookOver: dead };
		}
		return null;
	}

	/** The line around `ticket`; the calls in it that died are removed. */
	#line(ticket: FilePath): Line {
		const dir = dirname(ticket);
		const own = basename(ticket);
		const others = namesIn(dir).filter(
			(name) => name !== own && this.#isWaiting(join(dir, name)),
		);
		return {
			ahead: others.filter((name) => name < own).length,
			asked: Math.max(1, ...others.map((name) => askedBy(join(dir, name)))),
		};
	}

	#isWaiting(ticket: FilePath): boolean {
		const pid = pidOf(Number(basename(ticket).split("-")[1]));
		if (pid === null || !isPidAlive(pid)) {
			drop(ticket);
			return false;
		}
		return isFresh(timeOf(ticket) ?? 0);
	}

	/** Every slot that a caller made so far. */
	#slots(): readonly Slot[] {
		return namesIn(this.#at.root)
			.filter((name) => SLOT.test(name))
			.map((name) => this.#slot(name));
	}

	#slot(name: string): Slot {
		const dir = join(this.#at.root, name);
		const turn = newestTurn(dir);
		const free = {
			dir,
			holder: null,
			asked: 1,
			dead: null,
			nextTurn: turn + 1,
		};
		const held = join(dir, String(turn));
		if (turn === 0 || isDone(held)) return free;
		const claim = claimOf(held);
		const holder = claim ?? UNKNOWN;
		const runs = isRunning(held, claim);
		if (runs) return { ...free, holder, asked: claim?.slots ?? 1 };
		const why =
			runs === null
				? "gave no sign of life for a minute, and nobody can tell if it still runs"
				: "is gone";
		return { ...free, dead: `"${holder.label}" ${why}` };
	}
}
