// run-log.ts: what `odin run` (run.ts) keeps on disk for a worktree, in
// `<git-common-dir>/odin/run/<worktree>/`: the lock (preserve-lock.ts), the files of each
// turn (`turns/`, run-launch.ts), and `steps.jsonl`, whose lines say
//   starting  this turn of a session is about to start, for this step;
//   ended     it ended this way (`finished`, or why it stopped);
//   asked     it ended with these questions to the developer;
//   command   this odin command ran, and how it ended.
// The newest turn decides what the next run does first: one with no end is followed
// again, and one that asked waits for `--answer`. A line that cannot be read after it is
// a Stopped, since a session may be behind it.
//
// Importable: RunLog, Step, Newest.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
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

/** The newest one: how it ended, and what it asked; both null while no run saw that. */
export type Newest = Step & {
	readonly ended: string | null;
	readonly asked: string | null;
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

type Found = { readonly step: Newest | null; readonly isTorn: boolean };

const withEnd = (found: Found, fields: Partial<Newest>): Found => ({
	...found,
	step: found.step && { ...found.step, ...fields },
});

/** What is known after the line `text`. */
const after = (found: Found, text: string): Found => {
	const line = lineOf(text);
	if (line.event === "command") return found;
	if (line.event === "ended")
		return withEnd(found, { ended: String(line.outcome) });
	if (line.event === "asked")
		return withEnd(found, { asked: String(line.asked) });
	if (line.event !== "starting" || !isStep(line))
		return { ...found, isTorn: true };
	const { id, turn, since, label, stage, next, key } = line as unknown as Step;
	const step = { id, turn, since, label, stage, next, key };
	return { step: { ...step, ended: null, asked: null }, isTorn: false };
};

export class RunLog {
	readonly root: string;
	readonly #file: string;

	constructor({ commonDir, root }: Repo) {
		this.root = join(commonDir, "odin", "run", cycleShardId(root));
		this.#file = join(this.root, "steps.jsonl");
	}

	/** Where the files of the turns go. */
	get turns(): string {
		return join(this.root, "turns");
	}

	add(line: Line): void {
		mkdirSync(this.root, { recursive: true });
		const at = new Date().toISOString();
		appendFileSync(
			this.#file,
			`${JSON.stringify({ schema: 2, at, ...line })}\n`,
		);
	}

	/** The step whose turn started last, or null. */
	newest(): Newest | null {
		if (!existsSync(this.#file)) return null;
		const lines = readFileSync(this.#file, "utf-8").split("\n").filter(Boolean);
		const { step, isTorn } = lines.reduce(after, { step: null, isTorn: false });
		if (!isTorn) return step;
		throw new Stopped(
			`cannot tell the last step: a line of ${this.#file} cannot be read; check that no session still works here, then delete that line`,
		);
	}
}
