// run.ts: `odin run [--feature <slug>] [[--answer-to=<id>] --answer=<text>]
// [--language <name>] [--max-steps <n>] [--dry-run]`, which moves this worktree's
// feature from step to step until a person is needed. It asks
// `odin next` what comes, does that one step, and asks again; run-step.ts says what may
// start at all:
//   command   the odin command runs here, in this process;
//   agent     a Claude session without a window gets the skill call (run-host.ts), and
//             the run says what it does until it ended (run-watch.ts);
//   person    it stops and says the decision.
// A session that has a question ends its turn with it: the run stops and shows it, and
// `odin run --answer-to=<id> --answer=<text>` gives the answer to that same session and
// goes on, in that session's worktree, from any checkout of the repository. So everything a
// person sees or says is in the window that runs `odin run`. Which session an answer may go
// to, with or without an id, is run-fleet.ts; `odin run --questions` is run-list.ts.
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
import {
	answerRecord,
	type Kept,
	keepAnswer,
	withdrawAnswer,
} from "./run-answer.ts";
import {
	checkAnswer,
	type QuestionId,
	questionId,
	worktreeOf,
} from "./run-fleet.ts";
import { Host } from "./run-host.ts";
import { keepLanguage, languageGiven, languageIn } from "./run-language.ts";
import { leadOf } from "./run-lead.ts";
import { LIST_SCHEMA, listQuestions } from "./run-list.ts";
import { RunLog, type Step } from "./run-log.ts";
import {
	answerPrompt,
	answerWith,
	idOf,
	plain,
	questionText,
	wordLines,
} from "./run-show.ts";
import { type Plan, planOf, Stopped, type Work } from "./run-step.ts";
import { type Ended, Undelivered, Unsure, watchTurn } from "./run-watch.ts";
import { type Repo, readRepo } from "./status-git.ts";

const USAGE =
	"odin run [--feature <slug>] [[--answer-to=<id>] --answer=<text>] [--language <name>] [--max-steps <n>] [--dry-run] | odin run --questions";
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
	/** The id of the question it answers; null when the call names none. */
	readonly to: QuestionId | null;
	/** The developer's language, kept for the runs after this one; null when not given. */
	readonly language: string | null;
	readonly maxSteps: number;
	readonly isDry: boolean;
};

const answerOf = (text: string | undefined, isDry: boolean): string | null => {
	if (text === undefined) return null;
	if (text.trim() === "") throw new UsageError("--answer takes the answer");
	if (isDry) throw new UsageError("--answer does not go with --dry-run");
	return text.trim();
};

const idGiven = (
	to: string | undefined,
	answer: string | undefined,
): QuestionId | null => {
	if (to === undefined) return null;
	const id = questionId(to);
	if (id === null)
		throw new UsageError(
			`--answer-to takes the id of a question, as in ba0a70fa.4: ${to}`,
		);
	if (answer === undefined)
		throw new UsageError("--answer-to goes with --answer=<text>");
	return id;
};

const OPTIONS = {
	feature: { type: "string" },
	answer: { type: "string" },
	"answer-to": { type: "string" },
	language: { type: "string" },
	questions: { type: "boolean" },
	"max-steps": { type: "string" },
	"dry-run": { type: "boolean" },
} as const;

/** What the call asks for: a run, or the list of the open questions. */
const parse = (args: readonly string[]): Call | "questions" => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	if (values.questions === true) {
		if (Object.keys(values).length > 1)
			throw new UsageError("--questions goes alone");
		return "questions";
	}
	return callOf(values);
};

const callOf = (
	values: ReturnType<typeof parseCall<typeof OPTIONS>>["values"],
): Call => {
	const { feature, answer, "max-steps": max = String(MAX_STEPS) } = values;
	if (!/^[1-9]\d{0,3}$/.test(max))
		throw new UsageError(`--max-steps takes a whole number from 1: ${max}`);
	const isDry = values["dry-run"] === true;
	return {
		next: feature === undefined ? [] : ["--feature", feature],
		answer: answerOf(answer, isDry),
		to: idGiven(values["answer-to"], answer),
		language: languageGiven(values.language),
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
		question: { readonly step: Step; readonly asked: string } | null = null,
	): CommandResult {
		const id = question === null ? null : idOf(question.step);
		const asked = question?.asked ?? null;
		const shown = question === null ? "" : questionText(question);
		return {
			status: "ok",
			exitCode: stopped === "dry-run" ? 0 : 1,
			summary: line,
			data: { stopped, state, next, id, asked, steps: [...this.#steps] },
			text: `${stopped === "dry-run" ? "DRY RUN" : "STOP"}: ${line}\n${shown}`,
			next,
		};
	}

	/** The stop that shows the questions of a session. */
	#ask(step: Step, asked: string): CommandResult {
		const line = `${step.label} ${step.stage} has a question for you (id ${idOf(step)}); nothing goes on until it is answered`;
		const at = { state: "asked", next: answerWith(step) };
		return this.#stop("question", at, line, { step, asked });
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

	/** What to do after the turn of `step`, noted as undelivered, for the reason `why`: its
	    answer is given again to the question it was for, which is open again. */
	#afterUndelivered({ id }: Step, { message, detail }: Undelivered): Stopped {
		const newest = this.#log.newest();
		if (newest?.step.id !== id || !newest.isReached)
			return new Stopped(
				`${message}; run odin run again to start the step anew`,
				detail,
			);
		const again = answerWith(newest.step);
		return new Stopped(
			newest.asked === null
				? `${message}; your words did not reach the session: say them again with ${again}, or run odin run again to start the step anew`
				: `${message}; your answer did not reach the session, so its question is still open: give the answer again with ${again}`,
			detail,
		);
	}

	/** Notes the turn of `step` that ended badly with `error`; the stop for it. */
	#endedBadly(step: Step, error: Stopped): Stopped {
		if (error instanceof Unsure)
			return new Stopped(error.message, [`log: ${this.#log.file}`]);
		const { id, turn } = step;
		const end = { event: "ended", id, turn, outcome: error.message } as const;
		if (!(error instanceof Undelivered)) {
			this.#note(step, end);
			return error;
		}
		this.#note(step, { ...end, undelivered: true });
		return this.#afterUndelivered(step, error);
	}

	/** Waits for the end of the turn of `step`. The answer it brings counts as the
	    developer's from the moment that Claude starts on it, unless it did not arrive. */
	#watch(step: Step, answer: Kept | null): Ended {
		const { sleep, now } = this.#at;
		try {
			return watchTurn({
				host: this.#host,
				turn: step,
				since: step.since,
				say: (text) => this.#say(step, text),
				onStarted: () => {
					if (answer !== null) keepAnswer(this.#repo, step.id, answer);
				},
				sleep,
				now,
			});
		} catch (error) {
			if (error instanceof Undelivered && answer !== null)
				withdrawAnswer(this.#repo, step.id, answer);
			throw error instanceof Stopped ? this.#endedBadly(step, error) : error;
		}
	}

	/** Follows the turn of `step` to its end, and notes it: the stop when it asked. */
	#follow(step: Step, answer: Kept | null): CommandResult | null {
		const { id, turn, label, next, key, since } = step;
		const { asked, text } = this.#watch(step, answer);
		const took = tookText(this.#at.now() - since);
		const outcome = asked === null ? "finished" : "asked";
		this.#steps.push({ label, next, outcome, session: id });
		for (const line of wordLines(text)) this.#at.say(line);
		this.#say(step, `${outcome}, ${took}`);
		if (asked !== null) {
			this.#note(step, { event: "asked", id, turn, asked });
			return this.#ask(step, asked);
		}
		this.#note(step, { event: "ended", id, turn, outcome });
		this.#last = {
			key,
			look: `the session ended with "${plain(text)}". To answer it: ${answerWith(step)}`,
		};
		return null;
	}

	/** Starts the turn `given` with `prompt`, which brings `answer`, and follows it. */
	#turn(
		given: Omit<Step, "since">,
		prompt: string,
		answer: Kept | null = null,
	): CommandResult | null {
		const { label, stage } = given;
		const lead = leadOf(this.#host.sessions(), this.#repo.commonDir);
		if ("name" in lead) this.#say(given, `its tech lead is ${lead.name}`);
		else if (lead.isOdd)
			this.#say(
				given,
				`has no tech lead to ask, so you get it all: ${lead.why}`,
			);
		// The look at the sessions may take long, and the start has a limit of its own.
		const language = languageIn(this.#log.root, this.#repo.gitDir);
		const name = `odin ${label} ${stage}`;
		const step = { ...given, since: this.#at.now() };
		this.#log.add({ event: "starting", ...step, answer });
		this.#host.start(step, { name, prompt, lead, language });
		return this.#follow(step, answer);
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

	/** Gives the answer to the session it is for (run-fleet.ts), and follows it. */
	#answer(answer: string): CommandResult | null {
		const now = this.#at.now();
		const at = { repo: this.#repo, log: this.#log };
		const { step, asked, askedAt, tried } = checkAnswer(at, this.#call.to, now);
		this.#say(step, "goes on with your answer");
		return this.#turn(
			{ ...step, turn: tried + 1 },
			answerPrompt(answer),
			asked === null ? null : answerRecord({ asked, askedAt, answer, now }),
		);
	}

	/** What the newest session needs before anything may start: the answer it gets, the
	    question it has, or to be followed to its end. */
	#takeUp(): CommandResult | null {
		const { answer } = this.#call;
		if (answer !== null) return this.#answer(answer);
		const newest = this.#log.newest();
		if (newest === null || newest.ended !== null) return null;
		const { step, asked } = newest;
		if (asked !== null) return this.#ask(step, asked);
		this.#say(step, "following it again");
		return this.#follow(step, newest.answer);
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
			const { step, asked } = newest;
			if (asked !== null) return this.#ask(step, asked);
			return this.#stop(
				"dry-run",
				{ state: "at-work", next: step.next },
				`would follow the session of ${step.label} ${step.stage} again`,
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
		const { language } = this.#call;
		try {
			if (language !== null)
				keepLanguage(this.#log.root, this.#repo.gitDir, language);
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

/** `at`, in the worktree of the question that the call answers. */
const placeOf = (at: RunAt, { to }: Call): RunAt => {
	if (to === null) return at;
	const here = readRepo(at.cwd);
	const path = worktreeOf(here, to);
	if (path === realPosix(here.root)) return at;
	at.say(`${to.text} is in ${path}`);
	return { ...at, cwd: path };
};

const perform = (args: readonly string[], at: RunAt): CommandResult => {
	const call = parse(args);
	if (at.env.ODIN_RUN === "1")
		throw new Stopped(
			"this session was started by odin run, which goes on by itself when the session ends: do not start another one here",
		);
	if (call === "questions") return listQuestions(readRepo(at.cwd), at.now());
	const run = new Run(placeOf(at, call), call);
	return call.isDry ? run.dry() : run.live();
};

/** `odin run ...args` at `at`. */
export const runFeature = (
	args: readonly string[],
	at: RunAt,
): CommandResult => {
	try {
		return perform(args, at);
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

const RUN_SCHEMA = schema.object({
	stopped: schema.oneOfValues([
		"person",
		"question",
		"nothing-changed",
		"max-steps",
		"dry-run",
	]),
	state: TEXT,
	next: TEXT,
	/** The id of the question, for --answer-to; null when nothing was asked. */
	id: schema.oneOf(TEXT, schema.null()),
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
});

export const runCommand: Command = {
	name: "run",
	summary:
		"Move this worktree's feature from step to step, each in a fresh Claude session, and show what it does and asks here.",
	usage: USAGE,
	judges: false,
	dataSchema: schema.oneOf(RUN_SCHEMA, LIST_SCHEMA),
	run: (args, { cwd }) =>
		runFeature(args, {
			cwd,
			env: process.env,
			say: (line) => process.stderr.write(`${line}\n`),
			sleep,
			now: Date.now,
		}),
};
