// run-watch.ts: waits for one background session of `odin run` (run.ts) to finish its
// step. Every POLL_MS it reads the session (run-host.ts) and the ask markers it left
// (skills/_shared/asks.mjs):
//   waits for the developer   the session is `blocked` or its process `waiting`, or a
//       question of the session or of one of its subagents is open, whatever its state
//       says: one line with `claude attach`, until it works on. A question that shows
//       only as a marker is told from the second reading on, since the hook that clears
//       it runs while the session already reads `done`;
//   finished                  `done`, its process not busy, and none of that;
//   a Stopped (run-step.ts)   `failed` or `stopped` and idle, no longer listed, done with no
//       session id, or a marker that cannot be read. Nothing is started again.
// How long a session may take is not limited: it may wait for the developer for days. It
// is not silent either: a line every ten minutes while it works, and one to look when it
// reads as working and nothing runs.
//
// Importable: Watch, isAtWork, POLL_MS.

import { sessionAsks } from "../skills/_shared/asks.mjs";
import type { Host, Session } from "./run-host.ts";
import { Stopped } from "./run-step.ts";

export const POLL_MS = 5_000;
const POLLS_PER_MIN = 60_000 / POLL_MS;
/** After how many minutes a session with nothing running is told, and how often one
    that works is. */
const IDLE_MIN = 3;
const STILL_MIN = 10;

type Watched = {
	readonly host: Host;
	readonly id: string;
	readonly commonDir: string;
	/** Prints a line about the step. */
	readonly say: (text: string) => void;
	readonly sleep: (ms: number) => void;
	/** Notes how the session ended, for the next run. */
	readonly ended: (outcome: string) => void;
};

const attach = (id: string): string => `claude attach ${id}`;

/** True while its process works or waits: it may have been opened again since its state
    was written. */
const isRunning = ({ status }: Session): boolean =>
	status === "busy" || status === "waiting";

/** True when a question of the session `id`, whose full ids are `sessions`, or of its
    subagents is open. */
const hasQuestion = (
	{ commonDir, id }: Pick<Watched, "commonDir" | "id">,
	sessions: ReadonlySet<string>,
): boolean => {
	const { asks, untold } = sessionAsks(commonDir, sessions);
	if (untold !== null)
		throw new Stopped(
			`cannot tell whether session ${id} has an open question: ${untold}`,
		);
	return asks.length > 0;
};

/** True when a session that was seen to end works again, or waits for an answer. A
    failed or stopped one that is idle does not, even with a question open: nobody is
    there to hear the answer, and `odin next` asks about it. */
export const isAtWork = (session: Session, commonDir: string): boolean => {
	if (isRunning(session)) return true;
	const { id, state, sessionId } = session;
	if (state === "done")
		return hasQuestion({ commonDir, id }, new Set([sessionId ?? ""]));
	return state === "working" || state === "blocked";
};

const ENDINGS: readonly string[] = ["failed", "stopped"];

/** Throws for a session that ended without finishing. */
const refuseEnded = (session: Session, { id, ended }: Watched): void => {
	const { state } = session;
	if (!ENDINGS.includes(state) || isRunning(session)) return;
	ended(state);
	const how = state === "failed" ? "failed" : "was stopped";
	throw new Stopped(
		`session ${id} ${how} before its step was done: open it with ${attach(id)}, or run odin run again to go on from the records`,
	);
};

const isBlocked = ({ state, status }: Session): boolean =>
	state === "blocked" || status === "waiting";

/** The wait for one session. */
export class Watch {
	readonly #w: Watched;
	/** Every full id the session had: a `/clear` in it gives it a new one. */
	readonly #sessionIds = new Set<string>();
	#isTold = false;
	#markerReads = 0;
	#polls = 0;
	#idlePolls = 0;

	constructor(watched: Watched) {
		this.#w = watched;
	}

	#read(): Session {
		const { host, id } = this.#w;
		const session = host.read(id);
		if (session === null)
			throw new Stopped(
				`session ${id} is no longer listed by claude agents: run odin run again to go on from the records`,
			);
		refuseEnded(session, this.#w);
		if (session.sessionId !== null) this.#sessionIds.add(session.sessionId);
		else if (session.state === "done")
			throw new Stopped(
				`session ${id} is done, but the list gives no sessionId, so its open questions cannot be told; look with ${attach(id)}`,
			);
		return session;
	}

	/** What the session waits for, or null; "" for a question not yet told. */
	#waitsFor(session: Session): string | null {
		const isAsking = hasQuestion(this.#w, this.#sessionIds);
		this.#markerReads = isAsking ? this.#markerReads + 1 : 0;
		if (isBlocked(session))
			return session.waitingFor ?? "open it to see what it needs";
		if (!isAsking) return null;
		return this.#markerReads > 1 ? "an open question" : "";
	}

	#tell(what: string): void {
		if (this.#isTold || what === "") return;
		this.#isTold = true;
		this.#w.say(`waiting for you: ${what}   -> ${attach(this.#w.id)}`);
	}

	/** Reads the session once: true when its step is finished. */
	#isFinished(session: Session): boolean {
		const what = this.#waitsFor(session);
		if (what !== null) {
			this.#tell(what);
			return false;
		}
		this.#isTold = false;
		if (session.state === "done" && session.status !== "busy") return true;
		this.#tellTime(session);
		return false;
	}

	/** Says now and then that the session works, or once that nothing seems to run. */
	#tellTime({ status }: Session): void {
		const { say, id } = this.#w;
		this.#idlePolls = status === "busy" ? 0 : this.#idlePolls + 1;
		if (this.#idlePolls === IDLE_MIN * POLLS_PER_MIN)
			say(
				`nothing runs for ${IDLE_MIN} min, though it reads as working   -> ${attach(id)}`,
			);
		const isTime = this.#polls % (STILL_MIN * POLLS_PER_MIN) === 0;
		if (isTime && status === "busy")
			say(`still working, ${this.#polls / POLLS_PER_MIN} min`);
	}

	/** Waits until the session finished its step; returns it. */
	run(): Session {
		for (;;) {
			const session = this.#read();
			this.#polls += 1;
			if (this.#isFinished(session)) {
				this.#w.ended("finished");
				return session;
			}
			this.#w.sleep(POLL_MS);
		}
	}
}
