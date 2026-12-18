// run-log.ts: what `odin run` (run.ts) keeps on disk for a worktree, in
// `<git-common-dir>/odin/run/<worktree>/`: the lock (preserve-lock.ts), the output of the
// newest `claude --bg` (`start.log`), and `run.jsonl`, whose lines say
//   starting  a session is about to start, under this name;
//   started   it has this id;
//   ended     it ended this way (`finished`, `failed`, `stopped`, `gone`, `not started`);
//   command   this odin command ran, and how it ended.
// A last line `starting` or `started` is a step whose session may still work: a run that
// was killed left it, and the next run takes that session up (pending). A last line that
// cannot be read is a Stopped, since a session may be at work behind it.
//
// Importable: RunLog, Pending.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

/** A step whose session may still work. */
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
	(line.event === "starting" || typeof line.id === "string");

type Read = { readonly [field: string]: unknown };

/** The line `text` holds; an empty one when it is no JSON object. */
const lineOf = (text: string): Read => {
	try {
		return Object(JSON.parse(text)) as Read;
	} catch {
		return {};
	}
};

const OVER: readonly unknown[] = ["ended", "command"];
const OPEN: readonly unknown[] = ["starting", "started"];

/** The pending step `text` holds, null for a step that ended, undefined when it cannot
    be read. */
const pendingOf = (text: string): Pending | null | undefined => {
	const line = lineOf(text);
	if (OVER.includes(line.event)) return null;
	if (!OPEN.includes(line.event) || !isPending(line)) return undefined;
	return { id: null, ...line } as unknown as Pending;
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

	/** The step whose session may still work, or null. */
	pending(): Pending | null {
		if (!existsSync(this.#file)) return null;
		const last = readFileSync(this.#file, "utf-8").trimEnd().split("\n").at(-1);
		if (!last) return null;
		const pending = pendingOf(last);
		if (pending !== undefined) return pending;
		throw new Stopped(
			`cannot tell the last step: the last line of ${this.#file} cannot be read; look with claude agents for a session that still works, then delete that line`,
		);
	}
}
