// run-watch.ts: follows one turn of a session of `odin run` (run.ts) until its process
// ends, and says meanwhile what it does. Every POLL_MS it reads the new events
// (run-host.ts):
//   asked      the turn left a question (run-question.ts);
//   finished   it ended well without one;
//   a Stopped  it ended any other way, or never started, or its process is gone;
//   an Unsure  its process is gone, and whether the session still works cannot be told,
//              so it is not noted as ended and nothing may start beside it;
//   an Undelivered  it failed before the model said or did anything, so nothing it was
//              given arrived: Claude Code may print that it started, or an error of its
//              own, without any answer of the model. Its first event is told at once
//              (onStarted);
//   a Limited  it ended at Claude's usage limit (run-pause.ts), reached or not.
// The tokens the turn used (run-usage.ts), whether it used a tool, and the commits it made
// (run-commits.ts) are told once it ended, however (onOver).
// How long a turn may take is not limited. What it left running after it may be: at night
// that is ended once it hangs (run-hung.ts), `hungAfter` without a sign, with all that is
// under the turn's own process and nothing else. The turn is never silent: what the session says,
// at most every two minutes; every command that was refused; a question, also while
// something its turn started still runs; and when nothing was printed
// for five minutes, that, with the last thing it did.
//
// Importable: watchTurn, hasEndedWell, Ended, Work, Unsure, Undelivered, Limited.

import { killTreeAt } from "../skills/_shared/spawn-tree.mjs";
import { ranAt } from "./process-alive.ts";
import { commitsTold } from "./run-commits.ts";
import {
	type Event,
	type Host,
	isRunning,
	Stream,
	type Turn,
} from "./run-host.ts";
import { Leftover } from "./run-hung.ts";
import { type Failure, outageOf } from "./run-outage.ts";
import { firstLine, isLimit } from "./run-pause.ts";
import { joined, questionsIn, wordsOf } from "./run-question.ts";
import { ASKS_FIRST, answerWith, plain, readable } from "./run-show.ts";
import { Stopped } from "./run-step.ts";
import { tokensOf, type Usage } from "./run-usage.ts";

const POLL_MS = 2_000;
/** Until its first event: the answer must be kept before the session can act on it. */
const FIRST_POLL_MS = 200;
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

/** The turn ended and the model never answered its prompt; the message does not say what to do. */
export class Undelivered extends Stopped {
	override name = "Undelivered";
}

/** The turn ended at Claude's usage limit, with these words. */
export class Limited extends Stopped {
	override name = "Limited";
	readonly said: string;
	/** Whether the model answered in this turn. */
	readonly isReached: boolean;
	/** When Claude Code printed them (ms). */
	readonly saidAt: number;

	constructor(
		why: string,
		{ said, isReached, saidAt }: Pick<Limited, "said" | "isReached" | "saidAt">,
		detail: readonly string[],
	) {
		super(why, detail);
		this.said = said;
		this.isReached = isReached;
		this.saidAt = saidAt;
	}
}

/** How a turn ended: its last words, and its questions (the input of AskUserQuestion as
    JSON, or the words as they came). */
export type Ended = {
	readonly text: string;
	readonly asked: string | null;
	/** The last thing it did before something it left running was ended; null for none. */
	readonly hung: string | null;
};

/** What a turn used and did. */
export type Work = {
	/** Its tokens; null when unknown. */
	readonly usage: Usage | null;
	/** Whether the session used a tool. */
	readonly hasActed: boolean;
	/** The short ids of the commits it made (run-commits.ts). */
	readonly commits: readonly string[];
};

type Watched = {
	readonly host: Host;
	readonly turn: Turn;
	/** When the turn started (ms). */
	readonly since: number;
	/** The command that goes on with the run, from where the caller stands. */
	readonly goOn: string;
	readonly say: (text: string) => void;
	/** Called once, when Claude printed the first event of the turn. */
	readonly onStarted: () => void;
	/** Called with every event, as it comes. */
	readonly onEvent: (event: Event) => void;
	/** Called once the turn is followed no more. */
	readonly onOver: (work: Work) => void;
	/** How long what a turn started may run on after it without a sign (ms). */
	readonly hungAfter: () => number;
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

/** Whether `event` is of Claude: the lines of run-launch.ts are not, nor is no JSON. */
const isOfClaude = ({ type }: Event): boolean =>
	!/^(?:$|odin_)/.test(String(type ?? ""));

/** Whether the model said or did something in `event`. Claude Code prints its own errors,
    such as a usage limit, in the same form, marked as below. */
const isOfModel = ({ type, error, message }: Event): boolean =>
	type === "assistant" &&
	(error ?? null) === null &&
	Object(message).model !== "<synthetic>";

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
	hasStarted = false;
	/** True once the model answered: it has the prompt of the turn. */
	isReached = false;
	/** True once the session used a tool. */
	hasActed = false;
	/** The tokens its result says it used; null without them. */
	usage: Usage | null = null;
	/** When its process said that it started (ms); NaN when it did not say. */
	startedAt = Number.NaN;
	readonly refused: string[] = [];
	readonly commits: string[] = [];
	readonly #asked: string[] = [];
	/** The last words of the model. */
	#modelText = "";
	/** The kind of error of Claude Code's own last message, and the status of its result. */
	#kind: string | null = null;
	#status: number | null = null;
	#hasResult = false;

	/** What Claude Code said of the failure; `errors` is what it printed on stderr, which
	    counts only when it gave no result: a hook may print there too. */
	failureOf(errors: string): Failure {
		const own = this.#hasResult ? this.text : errors;
		const isOfModel = own !== "" && this.#modelText.includes(own);
		const words = isOfModel ? "" : own;
		return { status: this.#status, kind: this.#kind, words };
	}

	get asked(): string | null {
		return joined(this.#asked);
	}

	#onPart(part: Part): void {
		this.isOver = false;
		if (part.type === "tool_use") {
			this.action = actionOf(part);
			this.hasActed = true;
		}
		if (part.type !== "text" || typeof part.text !== "string") return;
		this.#asked.push(...questionsIn(part.text));
		this.news = cut(wordsOf(part.text)) || this.news;
	}

	/** Notes who spoke in the message `event`: the model, or Claude Code itself. */
	#onVoice(event: Event): void {
		if (event.type !== "assistant") return;
		if (!isOfModel(event)) {
			this.#kind = typeof event.error === "string" ? event.error : null;
			return;
		}
		this.#kind = null;
		for (const { type, text } of partsOf(event))
			if (type === "text") this.#modelText = String(text);
	}

	#onResult({ is_error, result, subtype, usage, api_error_status }: Event) {
		this.isOver = true;
		this.#hasResult = true;
		this.#status =
			typeof api_error_status === "number" ? api_error_status : null;
		this.usage = tokensOf(usage);
		this.text = typeof result === "string" ? result.trim() : "";
		this.#asked.push(...questionsIn(this.text));
		const isGood = is_error === false && subtype === "success";
		this.failure = isGood ? null : cut(this.text) || String(subtype);
	}

	add(event: Event): void {
		this.hasStarted ||= isOfClaude(event);
		this.isReached ||= isOfModel(event);
		this.#onVoice(event);
		if (event.type === "odin_start") {
			this.pid = Number(event.pid);
			this.startedAt = Number(event.at);
		}
		if (event.type === "odin_exit") this.exit = event;
		if (event.type === "result") this.#onResult(event);
		if (event.subtype === "permission_denied")
			this.refused.push(cut(String(event.message ?? this.action)));
		for (const part of partsOf(event)) this.#onPart(part);
		this.commits.push(...commitsTold(event));
	}
}

class Watcher {
	readonly #w: Watched;
	readonly #stream: Stream;
	readonly #told = new Told();
	#shown: string | null = null;
	#newsAt: number;
	#quietAt: number;
	/** When the turn printed something last. */
	#eventAt: number;
	/** When its turn was last seen not to be over. */
	#workedAt: number;
	#lookedAt = 0;
	#hasStarted = false;
	readonly #leftover: Leftover;

	constructor(watched: Watched) {
		this.#w = watched;
		this.#stream = new Stream(watched.host.base(watched.turn));
		this.#newsAt = watched.now() - NEWS_MS;
		this.#quietAt = watched.now();
		this.#eventAt = watched.now();
		this.#workedAt = watched.now();
		this.#leftover = new Leftover(watched.now());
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

	#stopped(why: string): Stopped {
		const errors = this.#w.host.errors(this.#w.turn);
		return Object.assign(this.#stopFor({ why, errors }), {
			outage: outageOf(this.#told.failureOf(errors)),
		});
	}

	#stopFor({
		why,
		errors,
	}: {
		readonly why: string;
		readonly errors: string;
	}): Stopped {
		const { turn, goOn } = this.#w;
		const { asked, isReached } = this.#told;
		const what = `the session stopped before its step was done: ${why}${errors === "" ? "" : ` (${errors})`}`;
		const detail = [
			...(asked === null ? [] : ["it had asked:", ...readable(asked)]),
			`session: claude --resume ${turn.id}`,
		];
		const { failure, text } = this.#told;
		if (failure !== null && isLimit(text)) {
			const saidAt = this.#stream.changedAt ?? this.#w.now();
			const how = { said: plain(firstLine(text)), isReached, saidAt };
			return new Limited(what, how, detail);
		}
		return isReached
			? new Stopped(
					`${what}; run ${goOn} again to start the step anew${ASKS_FIRST}, or ${answerWith(turn, "go on")} to let the same session go on`,
					detail,
				)
			: new Undelivered(what, detail);
	}

	/** Throws when the turn did not start in time. From then on it cannot start late. */
	#refuseUnstarted(): void {
		const { host, turn, since, now } = this.#w;
		if (now() - since >= START_MS && host.claim(turn))
			throw this.#stopped("it did not start");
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
		const { host, turn, since, now, goOn } = this.#w;
		if (this.#hasSign(changedAt)) return null;
		this.#lookedAt = now();
		const isAtWork = host.isAtWork(turn, since);
		if (isAtWork === null)
			throw new Unsure(
				`the process behind the session is gone, and claude agents does not say whether the session still works; look with claude agents for ${turn.id}, then run ${goOn} again`,
			);
		if (isAtWork) return null;
		if (this.#told.failure === null) return this.#result();
		throw this.#stopped("its process is gone");
	}

	#result(hung: string | null = null): Ended {
		const { text, asked } = this.#told;
		return { text: wordsOf(text), asked, hung };
	}

	/** Why what the turn left running hangs (run-hung.ts); null while it does not. */
	#hungFor(): string | null {
		const { now, since, hungAfter } = this.#w;
		const { isOver, pid } = this.#told;
		if (pid === null || !isRunning(pid, since)) return null;
		const why = isOver
			? this.#leftover.hung({
					...{ now: now(), pid, eventAt: this.#eventAt },
					limit: hungAfter(),
				})
			: null;
		if (!isOver || why !== null) this.#leftover.restart(now());
		return why;
	}

	/** The pid of this turn while it is still that of its process, else null: the system gives
	    a pid out again. Nothing is ended unless that is certain. */
	#ownPid(): number | null {
		const { pid, startedAt } = this.#told;
		const isOwn = pid === null ? false : ranAt(pid, startedAt);
		if (isOwn === true) return pid;
		// Its own process is gone then, which #gone looks at.
		if (isOwn === false) this.#told.pid = null;
		else
			this.#w.say(
				`what it left running may hang, and is not ended: nobody can tell whether the process ${pid} is still the one it started`,
			);
		return null;
	}

	/** Ends what the turn left running once it hangs: only the tree of the process that this
	    turn is. How the turn ended, or null while that may go on. */
	#endHung(): Ended | null {
		const { say } = this.#w;
		const { action } = this.#told;
		const why = this.#hungFor();
		const pid = why === null ? null : this.#ownPid();
		if (pid === null) return null;
		const { ok, detail } = killTreeAt(pid);
		if (!ok) {
			say(`what it left running cannot be ended: ${detail}`);
			return null;
		}
		say(`ended what it left running, ${why}`);
		if (this.#told.failure !== null)
			throw this.#stopped("what it left running was ended");
		return this.#result(action);
	}

	#ended({ status, code, message, signal }: Event): Ended {
		if (code === "ENOENT")
			throw new Undelivered(
				"there is no claude command on PATH: install Claude Code, or add it to PATH",
			);
		const { failure } = this.#told;
		const why = String(message ?? signal ?? `exit ${status}`);
		if (status !== 0 || failure !== null)
			throw this.#stopped([failure, why].filter(Boolean).join(", "));
		return this.#result();
	}

	/** Reads what is new; how the turn ended, or null. */
	#look(): Ended | null {
		this.#readNew();
		const { exit } = this.#told;
		if (exit !== null) return this.#ended(exit);
		this.#tellNews();
		this.#tellQuestion();
		this.#tellQuiet();
		const hung = this.#endHung();
		if (hung !== null) return hung;
		const { changedAt } = this.#stream;
		if (changedAt !== null) return this.#gone(changedAt);
		this.#refuseUnstarted();
		return null;
	}

	/** Takes in what the turn printed since the last look. */
	#readNew(): void {
		const events = this.#stream.read();
		for (const event of events) {
			this.#told.add(event);
			this.#w.onEvent(event);
		}
		if (this.#told.hasStarted && !this.#hasStarted) {
			this.#hasStarted = true;
			this.#w.onStarted();
		}
		if (events.length > 0) {
			this.#quietAt = this.#w.now();
			this.#eventAt = this.#quietAt;
		}
		for (const refused of this.#told.refused.splice(0))
			this.#w.say(`refused: ${refused}`);
	}

	run(): Ended {
		try {
			for (;;) {
				const ended = this.#look();
				if (ended !== null) return ended;
				this.#w.sleep(this.#hasStarted ? POLL_MS : FIRST_POLL_MS);
			}
		} finally {
			const { usage, hasActed, commits } = this.#told;
			this.#w.onOver({ usage, hasActed, commits });
		}
	}
}

/** Whether the turn ended well for certain and asked nothing, looked at once: its result is
    good, and it printed its last line, or its process is gone and Claude Code does not
    list its session. */
export const hasEndedWell = ({
	host,
	turn,
	since,
	now,
}: Pick<Watched, "host" | "turn" | "since"> & {
	readonly now: number;
}): boolean => {
	const stream = new Stream(host.base(turn));
	const told = new Told();
	for (const event of stream.read()) told.add(event);
	if (told.failure !== null || told.asked !== null) return false;
	if (told.exit !== null) return told.exit.status === 0;
	if ((stream.changedAt ?? since) > now - MIN_MS) return false;
	if (told.pid !== null && isRunning(told.pid, since)) return false;
	return host.isAtWork(turn, since) === false;
};

/** Waits until the turn ended (see the header). */
export const watchTurn = (watched: Watched): Ended =>
	new Watcher(watched).run();
