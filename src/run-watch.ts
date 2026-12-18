// run-watch.ts: follows one turn of a session of `odin run` (run.ts) until its process
// ends, and says meanwhile what it does. Every POLL_MS it reads the new events
// (run-host.ts):
//   asked      the turn ended with a QUESTION line;
//   finished   it ended well without one;
//   a Stopped  it ended any other way, or its process is gone. Nothing is started again.
// How long a turn may take is not limited, and it is never silent: what the session says,
// at most every two minutes; every command that was refused; and when nothing was printed
// for five minutes, that, with the last thing it did.
//
// Importable: watchTurn, Ended.

import {
	type Event,
	type Host,
	isRunning,
	plain,
	QUESTION,
	Stream,
	type Turn,
} from "./run-host.ts";
import { Stopped } from "./run-step.ts";

const POLL_MS = 2_000;
const MIN_MS = 60_000;
const NEWS_MS = 2 * MIN_MS;
const QUIET_MS = 5 * MIN_MS;
/** How long a turn may take to print its first line. */
const START_MS = MIN_MS;
const LINE = 200;

/** How a turn ended: its last message, and its questions (the input of AskUserQuestion as
    JSON, or the text as it came when it is none). */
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

const ASKED = new RegExp(`^[\\s>*\`]*${QUESTION}[:\\s]*(.+)$`, "gm");

/** What follows the last QUESTION in `text`, or null. */
const askedIn = (text: string): string | null =>
	[...text.matchAll(ASKED)]
		.at(-1)?.[1]
		?.replace(/`+\s*$/, "")
		.trim() ?? null;

class Watcher {
	readonly #w: Watched;
	readonly #stream: Stream;
	#pid: number | null = null;
	#text = "";
	#asked: string | null = null;
	#failure: string | null = "it was cut off";
	#exit: Event | null = null;
	#action = "nothing yet";
	#news: string | null = null;
	#newsAt: number;
	#quietAt: number;

	constructor(watched: Watched) {
		this.#w = watched;
		this.#stream = new Stream(watched.host.base(watched.turn));
		this.#newsAt = watched.now() - NEWS_MS;
		this.#quietAt = watched.now();
	}

	#onPart(part: Part): void {
		if (part.type === "tool_use") this.#action = actionOf(part);
		if (part.type !== "text" || typeof part.text !== "string") return;
		this.#asked = askedIn(part.text) ?? this.#asked;
		const [said = ""] = part.text.split(QUESTION);
		if (said.trim() !== "") this.#news = cut(said);
	}

	#onResult({ is_error, result, subtype }: Event): void {
		this.#text = typeof result === "string" ? result.trim() : "";
		this.#asked = askedIn(this.#text) ?? this.#asked;
		const isGood = is_error === false && subtype === "success";
		this.#failure = isGood ? null : cut(this.#text) || String(subtype);
	}

	#on(event: Event): void {
		if (event.type === "odin_start") this.#pid = Number(event.pid);
		if (event.type === "odin_exit") this.#exit = event;
		if (event.type === "result") this.#onResult(event);
		if (event.subtype === "permission_denied")
			this.#w.say(`refused: ${cut(String(event.message ?? this.#action))}`);
		for (const part of partsOf(event)) this.#onPart(part);
	}

	#tell(hasNew: boolean): void {
		const { now, say } = this.#w;
		if (hasNew) this.#quietAt = now();
		if (this.#news !== null && now() - this.#newsAt >= NEWS_MS) {
			say(`· ${this.#news}`);
			this.#news = null;
			this.#newsAt = now();
		}
		if (now() - this.#quietAt < QUIET_MS) return;
		this.#quietAt = now();
		say(`no sign of it for 5 min; the last thing it did: ${this.#action}`);
	}

	#stopped(why: string): Stopped {
		const { host, turn } = this.#w;
		const errors = host.errors(turn);
		return new Stopped(
			`the session stopped before its step was done: ${why}${errors === "" ? "" : ` (${errors})`}; run odin run again to start the step anew, or odin run --answer "go on" to let the same session go on`,
			[`session: claude --resume ${turn.id}`],
		);
	}

	/** Throws when the turn never started, or its process is gone without its last line. */
	#refuseGone(): void {
		const { since, now } = this.#w;
		const { changedAt } = this.#stream;
		if (changedAt === null || this.#pid === null) {
			if (now() - since < START_MS) return;
			throw this.#stopped("it did not start");
		}
		// What it started may outlive it, so a file that still grows is not gone.
		if (isRunning(this.#pid, since) || now() - changedAt < MIN_MS) return;
		throw this.#stopped("its process is gone");
	}

	#ended({ status, code, message, signal }: Event): Ended {
		if (code === "ENOENT")
			throw new Stopped(
				"there is no claude command on PATH: install Claude Code, or add it to PATH, then run odin run again",
			);
		const why = String(message ?? signal ?? `exit ${status}`);
		if (status !== 0 || this.#failure !== null)
			throw this.#stopped([this.#failure, why].filter(Boolean).join(", "));
		return { text: this.#text, asked: this.#asked };
	}

	run(): Ended {
		for (;;) {
			const events = this.#stream.read();
			for (const event of events) this.#on(event);
			if (this.#exit !== null) return this.#ended(this.#exit);
			this.#tell(events.length > 0);
			this.#refuseGone();
			this.#w.sleep(POLL_MS);
		}
	}
}

/** Waits until the turn ended (see the header). */
export const watchTurn = (watched: Watched): Ended =>
	new Watcher(watched).run();
