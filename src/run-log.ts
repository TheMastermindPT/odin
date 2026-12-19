// run-log.ts: what `odin run` (run.ts) keeps on disk for a worktree, in
// `<git-common-dir>/odin/run/<worktree>/`: the lock (preserve-lock.ts), the files of each
// turn (`turns/`, run-launch.ts), and `steps.jsonl`, whose lines say
//   starting  this turn of a session is about to start, for this step;
//   ended     it ended this way (`finished`, or why it stopped);
//   asked     it ended with these questions to the developer;
//   command   this odin command ran, and how it ended.
// The newest turn decides what the next run does first: one with no end is followed
// again, and one that asked waits for its answer. A question is answered when a later turn
// started. Its id (run-show.ts idOf) is the session and the turn of the `starting` line, so
// a log of an earlier version has ids too. A line that cannot be read, or that is the end
// of another session, after the newest turn is a Stopped, since a session may be behind it.
//
// Importable: RunLog, readLog, LOG_NAME, Step, Newest, Log.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import type { Turn } from "./run-host.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

/** A step and the turn of the session that does it. */
export type Step = Turn & {
	/** When the turn was about to start (ms). */
	readonly since: number;
	readonly label: string;
	readonly stage: string;
	/** The skill call its session got. */
	readonly next: string;
	/** The step's key (run-step.ts), to tell whether the records moved since. */
	readonly key: string;
};

/** A turn: how it ended, and what it asked; both null while no run saw that. */
export type Newest = {
	readonly step: Step;
	readonly ended: string | null;
	readonly asked: string | null;
	/** When it asked (ISO); null when it did not, or the line does not say. */
	readonly askedAt: string | null;
	/** True when the run did a command after it. */
	readonly isPassed: boolean;
};

type Line =
	| ({ readonly event: "starting" } & Step)
	| { readonly event: "ended"; readonly id: string; readonly outcome: string }
	| { readonly event: "asked"; readonly id: string; readonly asked: string }
	| {
			readonly event: "command";
			readonly next: string;
			readonly outcome: string;
	  };

const TEXTS = ["id", "label", "stage", "next", "key"] as const;

type Read = { readonly [field: string]: unknown };

const isStep = (line: Read): boolean =>
	typeof line.since === "number" &&
	typeof line.turn === "number" &&
	TEXTS.every((field) => typeof line[field] === "string");

/** The line `text` holds; an empty one when it is no JSON object. */
const lineOf = (text: string): Read => {
	try {
		return Object(JSON.parse(text)) as Read;
	} catch {
		return {};
	}
};

/** What a log holds. */
export type Log = {
	/** Every turn, in the order they started. */
	readonly turns: readonly Newest[];
	/** The number of the first damaged line after the newest turn started, or null. */
	readonly damaged: number | null;
	/** The number of the first damaged line of all, or null. */
	readonly lost: number | null;
};

const EMPTY: Log = { turns: [], damaged: null, lost: null };

const withDamage = (log: Log, number: number): Log => ({
	...log,
	damaged: log.damaged ?? number,
	lost: log.lost ?? number,
});

/** `log` with `fields` for its newest turn. */
const withEnd = (log: Log, fields: Partial<Newest>): Log => ({
	...log,
	turns: log.turns.with(-1, { ...(log.turns.at(-1) as Newest), ...fields }),
});

const textOr = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

/** What a line that is no start says of the newest turn; null when it cannot be one. */
const endOf = (line: Read, newest: Newest): Partial<Newest> | null => {
	if (line.event === "command") return { isPassed: true };
	if (line.id !== newest.step.id) return null;
	if (line.event === "ended") return { ended: String(line.outcome) };
	return line.event === "asked" && typeof line.asked === "string"
		? { asked: line.asked, askedAt: textOr(line.at) }
		: null;
};

const started = (log: Log, line: Read): Log => {
	const { id, turn, since, label, stage, next, key } = line as unknown as Step;
	const turnOf: Newest = {
		step: { id, turn, since, label, stage, next, key },
		ended: null,
		asked: null,
		askedAt: null,
		isPassed: false,
	};
	return { ...log, turns: [...log.turns, turnOf], damaged: null };
};

/** What is known after the line `text`, the one with this `index`. */
const after = (log: Log, text: string, index: number): Log => {
	if (text === "") return log;
	const line = lineOf(text);
	if (line.event === "starting" && isStep(line)) return started(log, line);
	const newest = log.turns.at(-1);
	if (newest === undefined)
		return line.event === "command" ? log : withDamage(log, index + 1);
	const end = endOf(line, newest);
	return end === null ? withDamage(log, index + 1) : withEnd(log, end);
};

/** The log `file`, an empty one when there is none; throws a Stopped when it is there and
    cannot be opened. */
export const readLog = (file: string): Log => {
	let text: string;
	try {
		text = readFileSync(file, "utf-8");
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code === "ENOENT") return EMPTY;
		throw new Stopped(
			`cannot tell the last step: ${file} cannot be read (${code})`,
		);
	}
	return text.split("\n").reduce(after, EMPTY);
};

export const LOG_NAME = "steps.jsonl";

export class RunLog {
	readonly root: string;
	readonly file: string;

	constructor({ commonDir, root }: Pick<Repo, "commonDir" | "root">) {
		this.root = join(commonDir, "odin", "run", cycleShardId(root));
		this.file = join(this.root, LOG_NAME);
	}

	/** Where the files of the turns go. */
	get turns(): string {
		return join(this.root, "turns");
	}

	add(line: Line): void {
		mkdirSync(this.root, { recursive: true });
		const at = new Date().toISOString();
		appendFileSync(
			this.file,
			`${JSON.stringify({ schema: 2, at, ...line })}\n`,
		);
	}

	/** The turn that started last, or null. */
	newest(): Newest | null {
		const { turns, damaged } = readLog(this.file);
		if (damaged === null) return turns.at(-1) ?? null;
		throw new Stopped(
			`cannot tell the last step: line ${damaged} of ${this.file} is damaged; check that no session still works here, then delete that line`,
		);
	}
}
