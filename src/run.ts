// run.ts: `odin run [--feature <slug>] [--answer=<text>] [--max-steps <n>] [--dry-run]`,
// which moves this worktree's feature from step to step until a person is needed. It asks
// `odin next` what comes, does that one step, and asks again; run-step.ts says what may
// start at all:
//   command   the odin command runs here, in this process;
//   agent     a Claude session without a window gets the skill call (run-host.ts), and
//             the run says what it does until it ended (run-watch.ts);
//   person    it stops and says the decision.
// A session that has a question ends its turn with it: the run stops and shows it, and
// `odin run --answer=<text>` gives the answer to that same session and goes on. So
// everything a person sees or says is in the window that runs `odin run`.
// It never approves, accepts, answers, pushes or opens a pull request, and it never judges
// a step by what a session says: only `odin next` reads the records again. The same answer
// twice means the step recorded nothing, so it stops (`nothing changed`).
//
// One run per worktree (the lock), and one session: run-log.ts says what the newest one
// did. Ending the run does not end its session, so the next run first follows a session
// with no end, or shows a question that has no answer yet, before anything starts.
//
// The lines of a run go to stderr as they happen; stdout gets one `STOP: ` line at the
// end (and the questions, if any), or the envelope with --get or when it is broken.
// Exit 0: a dry run that could go on. Exit 1: a person decides or answers, nothing
// changed, or --max-steps. Exit 2: broken.
//
// Importable: runCommand, runFeature, RunAt.

import { randomUUID } from "node:crypto";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	schema,
	toEnvelope,
	UsageError,
} from "./contract.ts";
import { nextCommand } from "./next.ts";
import { takeLock } from "./preserve-lock.ts";
import { keepAnswer } from "./run-answer.ts";
import { Host } from "./run-host.ts";
import { leadOf } from "./run-lead.ts";
import { type Newest, RunLog, type Step } from "./run-log.ts";
import {
	ANSWER_WITH,
	answerPrompt,
	plain,
	questionText,
	wordLines,
} from "./run-show.ts";
import { type Plan, planOf, Stopped, type Work } from "./run-step.ts";
import { type Ended, Unsure, watchTurn } from "./run-watch.ts";
import { type Repo, readRepo } from "./status-git.ts";

const USAGE =
	"odin run [--feature <slug>] [--answer=<text>] [--max-steps <n>] [--dry-run]";
const MAX_STEPS = 10;

/** Where a run happens, and the seams the tests use. */
export type RunAt = {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** Prints one line as it happens. */
	readonly say: (line: string) => void;
	readonly sleep: (ms: number) => void;
	readonly now: () => number;
};

type Call = {
	readonly next: readonly string[];
	readonly answer: string | null;
	readonly maxSteps: number;
	readonly isDry: boolean;
};

const answerOf = (text: string | undefined, isDry: boolean): string | null => {
	if (text === undefined) return null;
	if (text.trim() === "") throw new UsageError("--answer takes the answer");
	if (isDry) throw new UsageError("--answer does not go with --dry-run");
	return text.trim();
};

const parse = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, {
		feature: { type: "string" },
		answer: { type: "string" },
		"max-steps": { type: "string" },
		"dry-run": { type: "boolean" },
	});
	requirePositionals(positionals, 0, "nothing");
	const { feature, answer, "max-steps": max = String(MAX_STEPS) } = values;
	if (!/^[1-9]\d{0,3}$/.test(max))
		throw new UsageError(`--max-steps takes a whole number from 1: ${max}`);
	const isDry = values["dry-run"] === true;
	return {
		next: feature === undefined ? [] : ["--feature", feature],
		answer: answerOf(answer, isDry),
		maxSteps: Number(max),
		isDry,
	};
};

type Done = {
	readonly label: string;
	readonly next: string;
	readonly outcome: string;
	/** The id of its session, or null for a command. */
	readonly session: string | null;
};

type Ending =
	| "person"
	| "question"
	| "nothing-changed"
	| "max-steps"
	| "dry-run";

const COLUMN = 12;

/** `42 s`, or `3 min` from two minutes on. */
const tookText = (ms: number): string => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

const isMainCheckout = ({ gitDir, commonDir }: Repo): boolean =>
	realPosix(gitDir) === realPosix(commonDir);

class Run {
	readonly #at: RunAt;
	readonly #call: Call;
	readonly #repo: Repo;
	readonly #host: Host;
	readonly #log: RunLog;
	readonly #steps: Done[] = [];
	/** The key of the step done last, and where to look when it recorded nothing. */
	#last: { readonly key: string; readonly look: string } | null = null;

	/** The note on the base that was printed last. */
	#base: string | null = null;

	constructor(at: RunAt, call: Call) {
		this.#at = at;
		this.#call = call;
		this.#repo = readRepo(at.cwd);
		this.#log = new RunLog(this.#repo);
		const { env } = at;
		this.#host = new Host({ cwd: this.#repo.root, env, dir: this.#log.turns });
	}

	#plan(): Plan {
		const result = nextCommand.run(this.#call.next, { cwd: this.#repo.root });
		const plan = planOf(toEnvelope(nextCommand, result));
		this.#sayBase(plan);
		return plan;
	}

	/** Says which base the work counts from, when one was passed over: once, and again
	    only when it changed. */
	#sayBase({ label, base }: Plan): void {
		if (base === null || base === this.#base) return;
		this.#base = base;
		this.#say({ label, stage: "base" }, base);
	}

	/** Prints a line about the stage (or command) of the work `label`. */
	#say({ label, stage }: Pick<Step, "label" | "stage">, text: string): void {
		this.#at.say(`${label}: ${stage.padEnd(COLUMN)} ${text}`);
	}

	#stop(
		stopped: Ending,
		{ state, next }: Pick<Plan, "state" | "next">,
		line: string,
		asked: string | null = null,
	): CommandResult {
		return {
			status: "ok",
			exitCode: stopped === "dry-run" ? 0 : 1,
			summary: line,
			data: { stopped, state, next, asked, steps: [...this.#steps] },
			text: `${stopped === "dry-run" ? "DRY RUN" : "STOP"}: ${line}\n${asked === null ? "" : questionText(asked)}`,
			next,
		};
	}

	/** The stop that shows the questions of a session. */
	#ask({ label, stage }: Step, asked: string): CommandResult {
		const line = `${label} ${stage} has a question for you; nothing goes on until it is answered`;
		const at = { state: "asked", next: ANSWER_WITH };
		return this.#stop("question", at, line, asked);
	}

	/** Notes how the turn of `step` ended; its files are not needed after that. */
	#note(step: Step, line: Parameters<RunLog["add"]>[0]): void {
		this.#log.add(line);
		try {
			this.#host.forget(step);
		} catch (error) {
			this.#say(step, `its files could not be deleted: ${String(error)}`);
		}
	}

	/** Waits for the end of the turn of `step`; notes one that ended badly. */
	#watch(step: Step): Ended {
		const { sleep, now } = this.#at;
		try {
			return watchTurn({
				host: this.#host,
				turn: step,
				since: step.since,
				say: (text) => this.#say(step, text),
				sleep,
				now,
			});
		} catch (error) {
			if (error instanceof Unsure)
				throw new Stopped(error.message, [
					`log: ${this.#log.file} (delete its last line only when that session has ended)`,
				]);
			if (error instanceof Stopped)
				this.#note(step, {
					event: "ended",
					id: step.id,
					outcome: error.message,
				});
			throw error;
		}
	}

	/** Follows the turn of `step` to its end, and notes it: the stop when it asked. */
	#follow(step: Step): CommandResult | null {
		const { id, label, next, key, since } = step;
		const { asked, text } = this.#watch(step);
		const took = tookText(this.#at.now() - since);
		const outcome = asked === null ? "finished" : "asked";
		this.#steps.push({ label, next, outcome, session: id });
		for (const line of wordLines(text)) this.#at.say(line);
		this.#say(step, `${outcome}, ${took}`);
		if (asked !== null) {
			this.#note(step, { event: "asked", id, asked });
			return this.#ask(step, asked);
		}
		this.#note(step, { event: "ended", id, outcome });
		this.#last = {
			key,
			look: `the session ended with "${plain(text)}". To answer it: ${ANSWER_WITH}`,
		};
		return null;
	}

	/** Starts the turn `given` with `prompt`, and follows it. */
	#turn(given: Omit<Step, "since">, prompt: string): CommandResult | null {
		const { label, stage } = given;
		const lead = leadOf(this.#host.sessions(), this.#repo.commonDir);
		if ("name" in lead) this.#say(given, `its tech lead is ${lead.name}`);
		else if (lead.isOdd)
			this.#say(
				given,
				`has no tech lead to ask, so you get it all: ${lead.why}`,
			);
		// The look at the sessions may take long, and the start has a limit of its own.
		const step = { ...given, since: this.#at.now() };
		this.#log.add({ event: "starting", ...step });
		this.#host.start(step, { name: `odin ${label} ${stage}`, prompt, lead });
		return this.#follow(step);
	}

	#startSession(plan: Plan & { readonly kind: "agent" }): CommandResult | null {
		if (isMainCheckout(this.#repo))
			throw new Stopped(
				"odin run needs a linked worktree, so that its sessions do not edit the files you work on in the main checkout. Make one with git worktree add, and run odin run there",
			);
		const { label, stage, key, next } = plan;
		const step = { id: randomUUID(), turn: 1, label, stage, next, key };
		this.#say(step, "started");
		return this.#turn(step, next);
	}

	#runCommand(plan: Plan & { readonly kind: "command" }): null {
		const { label, name, command, args, key, next } = plan;
		const part = { label, stage: name };
		this.#say(part, "running");
		let result: CommandResult;
		try {
			result = command.run(args, { cwd: this.#repo.root });
		} catch (error) {
			result = brokenResult(error, command.usage);
		}
		const { envelope, exitCode } = toEnvelope(command, result);
		const outcome =
			exitCode === 0
				? "ok"
				: `${exitCode === 2 ? "broken: " : ""}${envelope.summary}`;
		this.#log.add({ event: "command", next, outcome });
		this.#say(part, outcome);
		this.#steps.push({ label, next, outcome, session: null });
		this.#last = {
			key,
			look: "the command above recorded nothing that moves it on",
		};
		return null;
	}

	#do(plan: Plan & Work): CommandResult | null {
		return plan.kind === "agent"
			? this.#startSession(plan)
			: this.#runCommand(plan);
	}

	/** Gives the answer to the newest session, and follows it. */
	#answer(newest: Newest | null, answer: string): CommandResult | null {
		if (newest === null)
			throw new Stopped("there is no session to answer: run odin run first");
		if (newest.ended === null && newest.asked === null)
			throw new Stopped(
				"the session still works and has asked nothing: run odin run to follow it",
			);
		const { ended: _, asked, ...step } = newest;
		const now = this.#at.now();
		if (asked !== null)
			keepAnswer(this.#repo, { id: step.id, asked, answer, now });
		this.#say(step, "goes on with your answer");
		const turn = { ...step, turn: step.turn + 1 };
		return this.#turn(turn, answerPrompt(answer));
	}

	/** What the newest session needs before anything may start: the answer it gets, the
	    question it has, or to be followed to its end. */
	#takeUp(): CommandResult | null {
		const newest = this.#log.newest();
		const { answer } = this.#call;
		if (answer !== null) return this.#answer(newest, answer);
		if (newest === null || newest.ended !== null) return null;
		if (newest.asked !== null) return this.#ask(newest, newest.asked);
		this.#say(newest, "following it again");
		return this.#follow(newest);
	}

	/** The stop before `plan`, or null when the run goes on with it. */
	#stopBefore(plan: Plan): CommandResult | null {
		const { next } = plan;
		if (plan.kind === "person")
			return this.#stop("person", plan, plan.decision);
		if (this.#last?.key === plan.key)
			return this.#stop(
				"nothing-changed",
				plan,
				`nothing changed: odin next still says ${next}; ${this.#last.look}`,
			);
		const ran = this.#steps.length;
		if (ran < this.#call.maxSteps) return null;
		return this.#stop(
			"max-steps",
			plan,
			`${ran} step${ran === 1 ? "" : "s"} ran (--max-steps); next is ${next}`,
		);
	}

	/** What a run would do first. */
	dry(): CommandResult {
		const newest = this.#log.newest();
		if (newest !== null && newest.ended === null) {
			if (newest.asked !== null) return this.#ask(newest, newest.asked);
			return this.#stop(
				"dry-run",
				{ state: "at-work", next: newest.next },
				`would follow the session of ${newest.label} ${newest.stage} again`,
			);
		}
		const plan = this.#plan();
		const stop = this.#stopBefore(plan);
		if (stop !== null) return stop;
		const how =
			plan.kind === "agent" ? "would start a session with" : "would run";
		return this.#stop("dry-run", plan, `${how} ${plan.next}`);
	}

	/** Goes from step to step until one of them stops it. */
	#walk(): CommandResult {
		let stop = this.#takeUp();
		while (stop === null) {
			const plan = this.#plan();
			stop = this.#stopBefore(plan);
			if (stop === null && plan.kind !== "person") stop = this.#do(plan);
		}
		return stop;
	}

	/** The run, under the worktree's lock. */
	live(): CommandResult {
		const lock = this.#lock();
		try {
			const result = this.#walk();
			return { ...result, diagnostics: lock.diagnostics };
		} catch (error) {
			if (!(error instanceof Stopped)) throw error;
			throw new Stopped(error.message, [...lock.diagnostics, ...error.detail]);
		} finally {
			lock.release();
		}
	}

	#lock(): ReturnType<typeof takeLock> {
		try {
			return takeLock(this.#log, new Date(), "odin");
		} catch (error) {
			throw new Stopped(
				error instanceof Error ? error.message : String(error),
				[
					`lock: ${this.#log.root}/lock (delete it only when that process is no odin run)`,
				],
			);
		}
	}
}

/** `odin run ...args` at `at`. */
export const runFeature = (
	args: readonly string[],
	at: RunAt,
): CommandResult => {
	try {
		const call = parse(args);
		if (at.env.ODIN_RUN === "1")
			throw new Stopped(
				"this session was started by odin run, which goes on by itself when the session ends: do not start another one here",
			);
		const run = new Run(at, call);
		return call.isDry ? run.dry() : run.live();
	} catch (error) {
		if (error instanceof UsageError) return brokenResult(error, USAGE);
		if (!(error instanceof Stopped)) throw error;
		return {
			status: "broken",
			summary: error.message,
			diagnostics: error.detail,
		};
	}
};

/** Blocks this process: the whole run is one synchronous call. */
const sleep = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const TEXT = schema.string();

export const runCommand: Command = {
	name: "run",
	summary:
		"Move this worktree's feature from step to step, each in a fresh Claude session, and show what it does and asks here.",
	usage: USAGE,
	judges: false,
	dataSchema: schema.object({
		stopped: schema.oneOfValues([
			"person",
			"question",
			"nothing-changed",
			"max-steps",
			"dry-run",
		]),
		state: TEXT,
		next: TEXT,
		/** What a session asks: the input of AskUserQuestion as JSON. */
		asked: schema.oneOf(TEXT, schema.null()),
		steps: schema.array(
			schema.object({
				label: TEXT,
				next: TEXT,
				outcome: TEXT,
				session: schema.oneOf(TEXT, schema.null()),
			}),
		),
	}),
	run: (args, { cwd }) =>
		runFeature(args, {
			cwd,
			env: process.env,
			say: (line) => process.stderr.write(`${line}\n`),
			sleep,
			now: Date.now,
		}),
};
