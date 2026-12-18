// run-log.ts: what `odin run` (run.ts) keeps on disk for a worktree, in
// `<git-common-dir>/odin/run/<worktree>/`: the lock (preserve-lock.ts), the output of the
// newest `claude --bg` (`start.log`), and `run.jsonl`, whose lines say
//   starting  a session is about to start, under this name;
//   started   it has this id;
//   ended     it ended this way (`finished`, `failed`, `stopped`, `gone`, `not started`);
//   command   this odin command ran, and how it ended.
// The newest session is the one that may work in this worktree, also after `ended`: the
// developer can open it and let it go on. So the next run looks at it first (newest). A
// line that cannot be read after it is a Stopped, since a session may be behind it.
//
// Importable: RunLog, Pending, Newest.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

/** A step and its session. */
export type Pending = {
	/** When it was about to start (ms). */
	readonly since: number;
	readonly name: string;
	readonly label: string;
	readonly stage: string;
	/** The skill call its session got. */
	readonly next: string;
	/** The step's key (run-step.ts), to tell whether the records moved since. */
	readonly key: string;
	/** Null when the run was killed before it learned the id. */
	readonly id: string | null;
};

/** The newest one, and how it ended; null while no run saw it end. */
export type Newest = Pending & { readonly ended: string | null };

type Line =
	| ({ readonly event: "starting" } & Omit<Pending, "id">)
	| ({ readonly event: "started" } & Pending)
	| { readonly event: "ended"; readonly id?: string; readonly outcome: string }
	| {
			readonly event: "command";
			readonly next: string;
			readonly outcome: string;
	  };

const TEXTS = ["name", "label", "stage", "next", "key"] as const;

const isPending = (line: Read): boolean =>
	typeof line.since === "number" &&
	TEXTS.every((field) => typeof line[field] === "string") &&
	(line.event === "starting" ||
		(line.event === "started" && typeof line.id === "string"));

type Read = { readonly [field: string]: unknown };

/** The line `text` holds; an empty one when it is no JSON object. */
const lineOf = (text: string): Read => {
	try {
		return Object(JSON.parse(text)) as Read;
	} catch {
		return {};
	}
};

type Found = {
	readonly step: Newest | null;
	/** The one before it, which counts again when `step` turns out not to have started. */
	readonly before: Newest | null;
	/** True when a line after `step` cannot be read. */
	readonly isTorn: boolean;
};

const NONE: Found = { step: null, before: null, isTorn: false };

const withEnd = (found: Found, outcome: unknown): Found => {
	const { step, before } = found;
	const neverSeen = outcome === "gone" && step?.id === null && before !== null;
	if (outcome === "not started" || neverSeen) return { ...found, step: before };
	return { ...found, step: step && { ...step, ended: String(outcome) } };
};

const withStart = (found: Found, line: Read): Found => {
	if (!isPending(line)) return { ...found, isTorn: true };
	const step = { id: null, ...line, ended: null } as unknown as Newest;
	const before = line.event === "starting" ? found.step : found.before;
	return { step, before, isTorn: false };
};

/** What is known after the line `text`. */
const after = (found: Found, text: string): Found => {
	const line = lineOf(text);
	if (line.event === "command") return found;
	if (line.event === "ended") return withEnd(found, line.outcome);
	return withStart(found, line);
};

export class RunLog {
	readonly root: string;
	readonly #file: string;

	constructor({ commonDir, root }: Repo) {
		this.root = join(commonDir, "odin", "run", cycleShardId(root));
		this.#file = join(this.root, "run.jsonl");
	}

	/** Where the output of `claude --bg` goes. */
	get startLog(): string {
		return join(this.root, "start.log");
	}

	add(line: Line): void {
		mkdirSync(this.root, { recursive: true });
		const at = new Date().toISOString();
		appendFileSync(
			this.#file,
			`${JSON.stringify({ schema: 1, at, ...line })}\n`,
		);
	}

	/** The step whose session started last, or null. */
	newest(): Newest | null {
		if (!existsSync(this.#file)) return null;
		const lines = readFileSync(this.#file, "utf-8").split("\n").filter(Boolean);
		const { step, isTorn } = lines.reduce(after, NONE);
		if (!isTorn) return step;
		throw new Stopped(
			`cannot tell the last step: a line of ${this.#file} cannot be read; look with claude agents for a session that still works, then delete that line`,
		);
	}
}
