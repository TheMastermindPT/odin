// run-week-file.ts: the last reading of the week's Claude usage (run-week.ts), shared by
// every `odin run` of a repository in `<git-common-dir>/odin/run-week.json`:
//   week      `{ percent, resetsAt }`, or null; read_at and asked_at: when it was read, and
//             when `/usage` was last asked (ms, 0 for never).
// It comes from what the sessions print while they work (see), and from `/usage`, asked of
// `claude -p` before a feature starts when nothing was read or asked for an hour (ask).
// That question costs no tokens, but takes about 20 seconds, so it is asked rarely, and
// never while no step of `run.weekly_limit` could lower `run.max_features` and
// `night.stop_at_week_percent` is not set. It goes in on
// stdin: as an argument, Git Bash makes a path of `/usage`, and that is a question to the
// model, which costs.
// What cannot be read is said once in a run, and changes nothing: an older reading of the
// same week still counts, and without one `run.max_features` alone does.
//
// Importable: WeeklyUse.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import type { Event } from "./run-host.ts";
import { configOf } from "./run-limit.ts";
import { dayText } from "./run-pause.ts";
import {
	newerWeek,
	type Places,
	placesOf,
	type Week,
	weekInEvent,
	weekInReport,
} from "./run-week.ts";
import type { Repo } from "./status-git.ts";

const FRESH_MS = 3_600_000;
const ASK_MS = 60_000;

type Kept = {
	readonly week: Week | null;
	readonly read_at: number;
	readonly asked_at: number;
};
const NONE: Kept = { week: null, read_at: 0, asked_at: 0 };

type At = {
	readonly repo: Pick<Repo, "commonDir" | "root">;
	readonly env: NodeJS.ProcessEnv;
	readonly now: () => number;
	readonly say: (text: string) => void;
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const eventOf = (line: string): Event => {
	try {
		return Object(JSON.parse(line)) as Event;
	} catch {
		return {};
	}
};

const ARGS = [
	"-p",
	"--output-format",
	"stream-json",
	"--verbose",
	"--no-session-persistence",
];

/** What `/usage` answers; or why there is no answer. */
const askClaude = ({ repo, env, now }: At): Week | string => {
	const { stdout, error } = spawnToolSync("claude", ARGS, {
		cwd: repo.root,
		env: { ...env, ODIN_RUN: "1" },
		encoding: "utf-8",
		input: "/usage",
		timeout: ASK_MS,
		windowsHide: true,
	});
	if (error !== undefined) return `claude did not answer: ${error.message}`;
	return weekInReport(stdout.split("\n").map(eventOf), now());
};

const numberOr0 = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) ? value : 0;

const weekOf = (value: unknown): Week | null => {
	const { percent, resetsAt } = Object(value);
	return typeof percent === "number" && typeof resetsAt === "number"
		? { percent, resetsAt }
		: null;
};

export class WeeklyUse {
	readonly #at: At;
	readonly #file: string;
	#read: ReturnType<typeof configOf> | null = null;
	#hasSaid = false;

	constructor(at: At) {
		this.#at = at;
		this.#file = join(at.repo.commonDir, "odin", "run-week.json");
	}

	get #config(): ReturnType<typeof configOf> {
		this.#read ??= configOf(this.#at.repo);
		return this.#read;
	}

	/** Whether a reading could change anything: a step of the setting that lowers the
	    number of features, or the share at which a night stops. */
	get #canLower(): boolean {
		const { run, night } = this.#config;
		const { max_features, weekly_limit } = run;
		return (
			night.stop_at_week_percent !== null ||
			weekly_limit.steps.some((step) => step.max_features < max_features)
		);
	}

	/** What the file holds. It is only a copy of what can be read again, so a damaged one
	    counts as none, and the next start asks. */
	#kept(): Kept {
		try {
			const read = Object(JSON.parse(readFileSync(this.#file, "utf-8")));
			return {
				week: weekOf(read.week),
				read_at: numberOr0(read.read_at),
				asked_at: numberOr0(read.asked_at),
			};
		} catch {
			return NONE;
		}
	}

	#keep(kept: Kept): void {
		const part = `${this.#file}.${process.pid}`;
		try {
			mkdirSync(dirname(this.#file), { recursive: true });
			writeFileSync(part, JSON.stringify({ schema: 1, ...kept }));
			// Whole or not at all: other runs read it at any time.
			renameSync(part, this.#file);
		} catch (error) {
			this.#tell(`${this.#file} cannot be written: ${messageOf(error)}`);
		}
	}

	/** Says once in a run why there is no reading, and what counts without it. */
	#tell(why: string): void {
		if (this.#hasSaid) return;
		this.#hasSaid = true;
		const { week } = this.#kept();
		const stands = week !== null && week.resetsAt > this.#at.now();
		this.#at.say(
			`the week's Claude usage cannot be read (${why})${stands ? "; the last reading counts on" : ", so only run.max_features counts"}`,
		);
	}

	/** Whether there was a reading, or a try, in the last hour and in this week. */
	#isFresh({ week, read_at, asked_at }: Kept): boolean {
		const now = this.#at.now();
		const last = Math.max(read_at, asked_at);
		const hasReset =
			week !== null && week.resetsAt <= now && last < week.resetsAt;
		return !hasReset && Math.abs(now - last) < FRESH_MS;
	}

	/** Asks `/usage` when that can change something and nothing fresh is known. */
	ask(): void {
		if (!this.#canLower) return;
		const kept = this.#kept();
		if (this.#isFresh(kept)) return;
		const { say, now } = this.#at;
		say(
			"reading the week's Claude usage, which costs nothing and may take a minute",
		);
		const week = askClaude(this.#at);
		const asked_at = now();
		if (typeof week === "string") {
			this.#keep({ ...kept, asked_at });
			this.#tell(week);
		} else this.#keep({ week, read_at: asked_at, asked_at });
	}

	/** Keeps what `event`, printed by a session at work, says of the week. */
	see(event: Event): void {
		if (event.type !== "rate_limit_event" || !this.#canLower) return;
		const now = this.#at.now();
		const read = weekInEvent(event, now);
		if (read === "unreadable")
			this.#tell("an event has a form odin does not know");
		else if (read !== null) this.#take(read, now);
	}

	#take(read: Week, now: number): void {
		const kept = this.#kept();
		const week = newerWeek(kept.week, read);
		if (week !== null) this.#keep({ ...kept, week, read_at: now });
	}

	/** Why a night starts nothing new: the share of the week that the developer set for that
	    is used (`night.stop_at_week_percent`). Null while it is not, without a reading, or
	    with nothing set. */
	nightStop(): string | null {
		const most = this.#config.night.stop_at_week_percent;
		const week = most === null ? null : this.#kept().week;
		if (most === null || week === null) return null;
		const { percent, resetsAt } = week;
		return percent < most || resetsAt <= this.#at.now()
			? null
			: `${Math.floor(percent)}% of the week's Claude usage is used, and night.stop_at_week_percent is ${most} (the week resets at ${dayText(resetsAt)})`;
	}

	/** How many features may be at work now, and the setting that says so. */
	places(): Places {
		const week = this.#canLower ? this.#kept().week : null;
		return placesOf(week, this.#at.now(), this.#config.run);
	}
}
