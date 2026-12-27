// run-log.ts: what `odin run` (run.ts) keeps on disk for a worktree, in
// `<git-common-dir>/odin/run/<worktree>/`: the lock (preserve-lock.ts), the files of each
// turn (`turns/`, run-launch.ts), and `steps.jsonl`, whose lines say
//   starting  this turn of a session is about to start, for this step, in the worktree with
//             this id (run-place.ts), with the labels of the answer it brings, if any, and
//             `night` when it was given the rules of the night (run-night.ts), and `back`
//             when it is to take a change of the approved intent back (run-back.ts);
//   ended     it ended this way (`finished`, or why it stopped); `undelivered` when what it
//             brought never reached Claude; `acted` whether the session used a tool in it;
//   asked     it ended with these questions to the developer; `aside` when its session left
//             them to the developer in the night;
//   paused    it ended at Claude's usage limit, and the run waits until this time;
//   command   this odin command ran, and how it ended.
// A start and an end say the files that were uncommitted then, the run's own and the others
// (`left`, run-uncommitted.ts); a line without it says nothing of them, so what an earlier
// line says still stands.
// An end says the tokens its turn used (`tokens`, and its cache reads `cached`; null
// when unknown: run-usage.ts), and the commits that git told its session it made
// (`commits`: run-commits.ts).
// The newest turn decides what the next run does first: one with no end is followed
// again, and one that asked waits for its answer. A question is answered when a later turn
// of its session reached Claude: an undelivered one is dropped here, so the turn before it
// is the newest again, with its question and its id (run-show.ts idOf). A line that cannot
// be read, or that ends another turn than the newest, is a Stopped until a later turn
// starts, since a session may be behind it. A log of an earlier version has no `turn` on
// its ends and no worktree id, and is taken as it is.
//
// Importable: RunLog, readLog, LOG_NAME, Step, Newest, Log.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import type { Kept } from "./run-answer.ts";
import type { Turn } from "./run-host.ts";
import { madePlace, placeIn } from "./run-place.ts";
import { Stopped } from "./run-step.ts";
import { type Left, leftIn } from "./run-uncommitted.ts";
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
	/** When that was noted (ISO); null when it did not end, or the line does not say. */
	readonly endedAt: string | null;
	readonly asked: string | null;
	/** When it asked (ISO); null when it did not, or the line does not say. */
	readonly askedAt: string | null;
	/** Whether its session left the question to the developer in the night (run-night.ts). */
	readonly isAside: boolean;
	/** Whether it was given the rules of the night. */
	readonly isAtNight: boolean;
	/** Whether it was told to take back what it changed in an approved intent (run-back.ts). */
	readonly isBack: boolean;
	/** The answer it brings to its session, or null. */
	readonly answer: Kept | null;
	/** The id of its worktree; null in a log of an earlier version. */
	readonly place: string | null;
	/** The number of the last turn of its session that was tried. */
	readonly tried: number;
	/** False when its prompt never reached Claude, so that there is no session. */
	readonly isReached: boolean;
	/** Whether the session used a tool in it; null when the log does not say. */
	readonly hasActed: boolean | null;
	/** True when the run did a command after it. */
	readonly isPassed: boolean;
	/** What was uncommitted when it ended, or started; null when no line says it. */
	readonly left: Left | null;
};

/** What was uncommitted at a line; absent when git could not say. */
type WithLeft = { readonly left?: Left };

/** What an end says of the work of its turn. */
type WithWork = WithLeft & {
	readonly tokens?: number | null;
	readonly cached?: number | null;
	readonly commits?: readonly string[];
};

type Line =
	| ({
			readonly event: "starting";
			readonly answer: Kept | null;
			readonly night?: true;
			readonly back?: true;
	  } & Step &
			WithLeft)
	| ({
			readonly event: "ended";
			readonly outcome: string;
			readonly undelivered?: true;
			readonly acted?: boolean;
	  } & Turn &
			WithWork)
	| ({
			readonly event: "asked";
			readonly asked: string;
			readonly aside?: true;
	  } & Turn &
			WithWork)
	| ({ readonly event: "paused"; readonly until: string } & Turn)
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
	/** Every turn, in the order they started, without the dropped ones. */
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

/** `log` once its newest turn is known not to have reached Claude. */
const withoutNewest = (log: Log, fields: Partial<Newest>): Log => {
	const [before, newest] = log.turns.slice(-2);
	if (newest === undefined || before?.step.id !== newest.step.id)
		return withEnd(log, { ...fields, isReached: false });
	const turns = log.turns.slice(0, -1);
	return withEnd({ ...log, turns }, { tried: newest.tried });
};

const textOr = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

/** Whether `line` can be the end of `newest`. */
const isEndOf = (line: Read, { step, ended, asked }: Newest): boolean =>
	line.id === step.id &&
	(line.turn ?? step.turn) === step.turn &&
	ended === null &&
	asked === null;

/** `log` after the end of its newest turn that `line` tells; null when it tells none. */
const atEnd = (log: Log, line: Read): Log | null => {
	const left = leftIn(line.left) ?? log.turns.at(-1)?.left ?? null;
	if (line.event === "ended") {
		const { acted } = line;
		const hasActed = typeof acted === "boolean" ? acted : null;
		const fields = {
			...{ ended: String(line.outcome), endedAt: textOr(line.at) },
			...{ hasActed, left },
		};
		return line.undelivered === true
			? withoutNewest(log, fields)
			: withEnd(log, fields);
	}
	return line.event === "asked" && typeof line.asked === "string"
		? withEnd(log, {
				asked: line.asked,
				askedAt: textOr(line.at),
				isAside: line.aside === true,
				left,
			})
		: null;
};

const answerIn = (value: unknown): Kept | null => {
	const { at, question_at, questions } = Object(value);
	return typeof at === "string" && Array.isArray(questions)
		? { at, question_at: textOr(question_at), questions }
		: null;
};

const started = (log: Log, line: Read): Log => {
	const { id, turn, since, label, stage, next, key } = line as unknown as Step;
	const before = log.turns.at(-1);
	const tried = before?.step.id === id ? before.tried : 0;
	const newest: Newest = {
		step: { id, turn, since, label, stage, next, key },
		ended: null,
		endedAt: null,
		asked: null,
		askedAt: null,
		isAside: false,
		answer: answerIn(line.answer),
		isAtNight: line.night === true,
		isBack: line.back === true,
		place: textOr(line.place),
		tried: Math.max(tried, turn),
		isReached: true,
		hasActed: null,
		isPassed: false,
		left: leftIn(line.left),
	};
	return { ...log, turns: [...log.turns, newest], damaged: null };
};

/** What is known after the line `text`, the one with this `index`. */
const after = (log: Log, text: string, index: number): Log => {
	if (text === "") return log;
	const line = lineOf(text);
	if (line.event === "starting" && isStep(line)) return started(log, line);
	// A pause only says why the next turn starts later.
	return line.event === "paused" ? log : afterEnd(log, line, index);
};

/** What is known after `line`, one that is no start, the one with this `index`. */
const afterEnd = (log: Log, line: Read, index: number): Log => {
	const newest = log.turns.at(-1);
	if (line.event === "command")
		return newest === undefined ? log : withEnd(log, { isPassed: true });
	const isEnd = newest !== undefined && isEndOf(line, newest);
	return (isEnd ? atEnd(log, line) : null) ?? withDamage(log, index + 1);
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

/** The log of the worktree `root`. */
export class RunLog {
	readonly root: string;
	readonly file: string;
	readonly #gitDir: string;

	constructor({
		commonDir,
		root,
		gitDir,
	}: Pick<Repo, "commonDir" | "root" | "gitDir">) {
		this.root = join(commonDir, "odin", "run", cycleShardId(root));
		this.file = join(this.root, LOG_NAME);
		this.#gitDir = gitDir;
	}

	/** Where the files of the turns go. */
	get turns(): string {
		return join(this.root, "turns");
	}

	add(line: Line): void {
		mkdirSync(this.root, { recursive: true });
		const at = new Date().toISOString();
		const place =
			line.event === "starting" ? { place: madePlace(this.#gitDir) } : {};
		appendFileSync(
			this.file,
			`${JSON.stringify({ schema: 2, at, ...line, ...place })}\n`,
		);
	}

	/** What the log holds, with the turns of a former worktree at this path apart. */
	read(): Log & { readonly former: readonly Newest[] } {
		const log = readLog(this.file);
		const place = placeIn(this.#gitDir);
		const isFormer = (turn: Newest): boolean =>
			turn.place !== null && turn.place !== place;
		return {
			...log,
			turns: log.turns.filter((turn) => !isFormer(turn)),
			former: log.turns.filter(isFormer),
		};
	}

	/** Until when the run waits for Claude's usage limit to reset, when the last line
	    says it does; else null. */
	pausedUntil(): number | null {
		let text = "";
		try {
			text = readFileSync(this.file, "utf-8");
		} catch {
			return null;
		}
		const last = lineOf(text.trimEnd().split("\n").at(-1) ?? "");
		const until =
			last.event === "paused" ? Date.parse(String(last.until)) : NaN;
		return Number.isNaN(until) ? null : until;
	}

	/** What the last turn here that says it left uncommitted, or null. */
	left(): Left | null {
		return (
			this.read().turns.findLast(({ left }) => left !== null)?.left ?? null
		);
	}

	/** The turn that started last, or null. */
	newest(): Newest | null {
		const { turns, damaged } = this.read();
		if (damaged === null) return turns.at(-1) ?? null;
		throw new Stopped(
			`cannot tell the last step: line ${damaged} of ${this.file} is damaged; once no session works here any more, rename that file: odin run then starts its step anew, and a question in it can no longer be answered`,
		);
	}
}
