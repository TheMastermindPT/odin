// run-watch.ts: follows one turn of a session of `odin run` (run.ts) until its process
// ends, and says meanwhile what it does. Every POLL_MS it reads the new events
// (run-host.ts):
//   asked      the turn left a question (run-question.ts);
//   finished   it ended well without one;
//   a Stopped  it ended any other way, or never started, or its process is gone;
//   an Unsure  its process is gone, and whether the session still works cannot be told,
//              so it is not noted as ended and nothing may start beside it.
// How long a turn may take is not limited, and it is never silent: what the session says,
// at most every two minutes; every command that was refused; a question, also while
// something its turn started still runs; and when nothing was printed
// for five minutes, that, with the last thing it did.
//
// Importable: watchTurn, Ended, Unsure.

import {
	type Event,
	type Host,
	isRunning,
	Stream,
	type Turn,
} from "./run-host.ts";
import { joined, questionsIn, wordsOf } from "./run-question.ts";
import { answerWith, plain, readable } from "./run-show.ts";
import { Stopped } from "./run-step.ts";

const POLL_MS = 2_000;
const MIN_MS = 60_000;
const NEWS_MS = 2 * MIN_MS;
const QUIET_MS = 5 * MIN_MS;
/** How long a process may take to end after its turn, before its question is said. */
const EXIT_MS = 30_000;
/** How long a turn may take to print its first line. */
const START_MS = MIN_MS;
const LINE = 200;

/** The session may still work, and nobody follows it. */
export class Unsure extends Stopped {
	override name = "Unsure";
}

/** How a turn ended: its last words, and its questions (the input of AskUserQuestion as
    JSON, or the words as they came). */
export type Ended = { readonly text: string; readonly asked: string | null };

type Watched = {
	readonly host: Host;
	readonly turn: Turn;
	/** When the turn started (ms). */
	readonly since: number;
	readonly say: (text: string) => void;
	readonly sleep: (ms: number) => void;
	readonly now: () => number;
};

type Part = { readonly [field: string]: unknown };

const cut = (text: string): string => {
	const line = plain(text);
	return line.length > LINE ? `${line.slice(0, LINE - 1)}…` : line;
};

/** The parts of a message of the main conversation; none for any other event. */
const partsOf = ({
	type,
	parent_tool_use_id,
	message,
}: Event): readonly Part[] => {
	if (type !== "assistant" || (parent_tool_use_id ?? null) !== null) return [];
	const content = (message as { content?: unknown } | undefined)?.content;
	return Array.isArray(content) ? content.map((part) => Object(part)) : [];
};

const DETAILS = ["description", "file_path", "command", "pattern", "skill"];

/** `Bash: Run the tests`. */
const actionOf = ({ name, input }: Part): string => {
	const given = Object(input) as Part;
	const detail = DETAILS.map((field) => given[field]).find(
		(value) => typeof value === "string" && value !== "",
	);
	return cut(detail === undefined ? String(name) : `${name}: ${detail}`);
};

/** What the events of a turn said so far. */
class Told {
	pid: number | null = null;
	text = "";
	failure: string | null = "it was cut off";
	exit: Event | null = null;
	action = "nothing yet";
	/** What the session said last and was not shown yet. */
	news: string | null = null;
	/** True from a result on, until the session says or does something again. */
	isOver = false;
	readonly refused: string[] = [];
	readonly #asked: string[] = [];

	get asked(): string | null {
		return joined(this.#asked);
	}

	#onPart(part: Part): void {
		this.isOver = false;
		if (part.type === "tool_use") this.action = actionOf(part);
		if (part.type !== "text" || typeof part.text !== "string") return;
		this.#asked.push(...questionsIn(part.text));
		this.news = cut(wordsOf(part.text)) || this.news;
	}

	#onResult({ is_error, result, subtype }: Event): void {
		this.isOver = true;
		this.text = typeof result === "string" ? result.trim() : "";
		this.#asked.push(...questionsIn(this.text));
		const isGood = is_error === false && subtype === "success";
		this.failure = isGood ? null : cut(this.text) || String(subtype);
	}

	add(event: Event): void {
		if (event.type === "odin_start") this.pid = Number(event.pid);
		if (event.type === "odin_exit") this.exit = event;
		if (event.type === "result") this.#onResult(event);
		if (event.subtype === "permission_denied")
			this.refused.push(cut(String(event.message ?? this.action)));
		for (const part of partsOf(event)) this.#onPart(part);
	}
}

class Watcher {
	readonly #w: Watched;
	readonly #stream: Stream;
	readonly #told = new Told();
	#shown: string | null = null;
	#newsAt: number;
	#quietAt: number;
	/** When its turn was last seen not to be over. */
	#workedAt: number;
	#lookedAt = 0;

	constructor(watched: Watched) {
		this.#w = watched;
		this.#stream = new Stream(watched.host.base(watched.turn));
		this.#newsAt = watched.now() - NEWS_MS;
		this.#quietAt = watched.now();
		this.#workedAt = watched.now();
	}

	#tellNews(): void {
		const { now, say } = this.#w;
		const { news } = this.#told;
		if (news === null || now() - this.#newsAt < NEWS_MS) return;
		say(`· ${news}`);
		this.#told.news = null;
		this.#newsAt = now();
	}

	/** A question of a turn that is over, while its process still runs. */
	#tellQuestion(): void {
		const now = this.#w.now();
		const { isOver, asked } = this.#told;
		if (!isOver) this.#workedAt = now;
		if (now - this.#workedAt < EXIT_MS) return;
		if (asked === null || asked === this.#shown) return;
		this.#shown = asked;
		this.#w.say(
			"has a question; it can be answered when what it started in the background ends:",
		);
		for (const line of readable(asked)) this.#w.say(line);
	}

	#tellQuiet(): void {
		const { now, say } = this.#w;
		if (now() - this.#quietAt < QUIET_MS) return;
		this.#quietAt = now();
		const { isOver, action } = this.#told;
		say(
			isOver
				? `its turn is over, but something it started still runs; the last thing it did: ${action}`
				: `no sign of it for 5 min; the last thing it did: ${action}`,
		);
	}

	#stopped(
		why: string,
		orElse = `, or ${answerWith(this.#w.turn, "go on")} to let the same session go on`,
	): Stopped {
		const { host, turn } = this.#w;
		const { asked } = this.#told;
		const errors = host.errors(turn);
		return new Stopped(
			`the session stopped before its step was done: ${why}${errors === "" ? "" : ` (${errors})`}; run odin run again to start the step anew${orElse}`,
			[
				...(asked === null ? [] : ["it had asked:", ...readable(asked)]),
				`session: claude --resume ${turn.id}`,
			],
		);
	}

	/** Throws when the turn did not start in time. From then on it cannot start late. */
	#refuseUnstarted(): void {
		const { host, turn, since, now } = this.#w;
		if (now() - since >= START_MS && host.claim(turn))
			throw this.#stopped("it did not start", this.#answerAgain());
	}

	/** What to do about the answer of a turn that never reached its session; nothing for a
	    first turn, which has no answer and no session to go on with. */
	#answerAgain(): string {
		const { turn } = this.#w;
		return turn.turn === 1
			? ""
			: `, or, since your answer did not reach it, give it again with ${answerWith(turn)}`;
	}

	/** True while the process behind the session runs, or a sign of it is fresh. */
	#hasSign(changedAt: number): boolean {
		const { since, now } = this.#w;
		const { pid } = this.#told;
		if (Math.max(changedAt, this.#lookedAt) > now() - MIN_MS) return true;
		return pid !== null && isRunning(pid, since);
	}

	/** How a turn ended whose process is gone without a last line; null while the session
	    may still work. What it started may outlive it, so Claude Code is asked too. */
	#gone(changedAt: number): Ended | null {
		const { host, turn, since, now } = this.#w;
		if (this.#hasSign(changedAt)) return null;
		this.#lookedAt = now();
		const isAtWork = host.isAtWork(turn, since);
		if (isAtWork === null)
			throw new Unsure(
				`the process behind the session is gone, and claude agents does not say whether the session still works; look with claude agents for ${turn.id}, then run odin run again`,
			);
		if (isAtWork) return null;
		if (this.#told.failure === null) return this.#result();
		throw this.#stopped("its process is gone");
	}

	#result(): Ended {
		const { text, asked } = this.#told;
		return { text: wordsOf(text), asked };
	}

	#ended({ status, code, message, signal }: Event): Ended {
		if (code === "ENOENT")
			throw new Stopped(
				"there is no claude command on PATH: install Claude Code, or add it to PATH, then run odin run again" +
					this.#answerAgain(),
			);
		const { failure } = this.#told;
		const why = String(message ?? signal ?? `exit ${status}`);
		if (status !== 0 || failure !== null)
			throw this.#stopped([failure, why].filter(Boolean).join(", "));
		return this.#result();
	}

	/** Reads what is new; how the turn ended, or null. */
	#look(): Ended | null {
		const events = this.#stream.read();
		for (const event of events) this.#told.add(event);
		if (events.length > 0) this.#quietAt = this.#w.now();
		for (const refused of this.#told.refused.splice(0))
			this.#w.say(`refused: ${refused}`);
		const { exit } = this.#told;
		if (exit !== null) return this.#ended(exit);
		this.#tellNews();
		this.#tellQuestion();
		this.#tellQuiet();
		const { changedAt } = this.#stream;
		if (changedAt !== null) return this.#gone(changedAt);
		this.#refuseUnstarted();
		return null;
	}

	run(): Ended {
		for (;;) {
			const ended = this.#look();
			if (ended !== null) return ended;
			this.#w.sleep(POLL_MS);
		}
	}
}

/** Waits until the turn ended (see the header). */
export const watchTurn = (watched: Watched): Ended =>
	new Watcher(watched).run();
