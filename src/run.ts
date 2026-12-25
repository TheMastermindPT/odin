// run.ts: `odin run [--worktree <path>] [--feature <slug>] [[--answer-to=<id>]
// --answer=<text>|--answer-file=<path>] [--language <name>] [--max-steps <n>]
// [--dry-run] [--log <file>]`, which moves the
// feature of this worktree, or of the one at <path> (run-target.ts), from step to step
// until a person is needed. It asks
// `odin next` what comes, does that one step, and asks again; run-step.ts says what may
// start at all:
//   command   the odin command runs here, in this process;
//   agent     a Claude session without a window gets the skill call (run-host.ts), and
//             the run says what it does until it ended (run-watch.ts);
//   person    it stops and says the decision, as a question with an id of its own
//             (run-decision.ts): an answer to that is kept, and starts nothing.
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
// with no end, or shows a question that has no answer yet, before anything starts. When
// that session was interrupted in the step that is still next (run-interrupted.ts), the
// run stops once with a decision: resume it, or start the step anew. It also stops before
// a new session would go over uncommitted work that no session of its own left
// (run-uncommitted.ts), until the developer lets it. How
// many features may run at once in the repository is run-limit.ts, and fewer near Claude's
// weekly limit run-week.ts: a run over that number ends its step, then waits for a place.
//
// A turn that ends at Claude's usage limit is no stop while its reset is near: the run
// says when it goes on, sleeps until then, and gives the same session CONTINUE, or the
// same prompt again when it never reached Claude (run-pause.ts says when it stops
// instead). The end of every turn says the tokens it used and the feature's total
// (run-usage.ts), and the log keeps them.
//
// The lines of a run go to stderr as they happen; stdout gets one `STOP: ` line at the
// end (and the questions, if any), or the envelope with --get or when it is broken. When
// the run works in another worktree than the caller's, every line begins with the feature
// and the slice, so that the outputs of two runs are told apart. `--log` keeps all of it in
// a file too, whose last line says how the run ended (run-copy.ts).
// Exit 0: a dry run that could go on, or a decision that was kept. Exit 1: a person decides or answers, nothing
// changed, or --max-steps. Exit 2: broken.
//
// Importable: runCommand, runFeature, RunAt.

import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isDecisionId } from "../skills/_shared/decision-id.mjs";
import { isOverlapId } from "../skills/_shared/overlap-answers.mjs";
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
import { addChoice, type Choice } from "./night-choices.ts";
import { rememberStarts, takeLock } from "./preserve-lock.ts";
import { adviceOf } from "./run-advice.ts";
import {
	answerRecord,
	dropAnswerTo,
	type Kept,
	keepAnswer,
	lateText,
	readAnswerOf,
	withdrawAnswer,
} from "./run-answer.ts";
import { answerGiven } from "./run-answer-file.ts";
import { copyGiven, type Where as WorksIn } from "./run-copy.ts";
import {
	askNow,
	type Decision,
	INTERRUPTED,
	isCarriedOut,
	isRuling,
	isToFinish,
	keepDecision,
	NIGHT_CHOICE,
	planAt,
	planIn,
	type StrangeWork,
	strangeText,
	strangeWorkIn,
	UNCOMMITTED,
	type Unfinished,
	unfinishedIn,
	wayOf,
} from "./run-decision.ts";
import {
	checkAnswer,
	mainOf,
	type QuestionId,
	questionId,
} from "./run-fleet.ts";
import { Host, openSessions } from "./run-host.ts";
import { interruptionOf, isStepOf, RESUME } from "./run-interrupted.ts";
import { keepLanguage, languageGiven, languageIn } from "./run-language.ts";
import { leadOf } from "./run-lead.ts";
import {
	featuresRun,
	maxFeatures,
	othersAt,
	roomWithin,
	runningPaths,
	startWithin,
} from "./run-limit.ts";
import { LIST_SCHEMA, listQuestions } from "./run-list.ts";
import { loadEnv, withEnv } from "./run-load.ts";
import { type Newest, RunLog, type Step } from "./run-log.ts";
import {
	asideIn,
	BROKEN_WAIT_MS,
	isToReply,
	MAX_BROKEN,
	MAX_STARTS,
	MAX_UNCHANGED,
	NIGHT_OVER,
	NIGHT_REPLY,
	NIGHT_STEPS,
	type Night,
	nightChoice,
	nightNow,
	nightPlan,
	nightRules,
	reviewContract,
} from "./run-night.ts";
import {
	featureAt,
	gateStart,
	isStarted,
	markStarted,
	START_ANYWAY,
} from "./run-overlap.ts";
import { overlapStop } from "./run-overlap-stop.ts";
import { watchRun } from "./run-overlap-watch.ts";
import { dropAskedPanels, dropOverlapPanels, type Who } from "./run-panels.ts";
import { isPast } from "./run-past.ts";
import { CONTINUE, MAX_WAIT_MS, type Pause, pauseOf } from "./run-pause.ts";
import { stepBack } from "./run-priority.ts";
import { renamedNote } from "./run-renamed.ts";
import {
	ASKS_FIRST,
	answerPrompt,
	answerTo,
	answerWith,
	idOf,
	plain,
	type Question,
	questionText,
	wordLines,
} from "./run-show.ts";
import { type Plan, Stopped, type Work } from "./run-step.ts";
import { type GoOn, goOnCommand, targetOf } from "./run-target.ts";
import {
	isContractRead,
	isOpenTrial,
	openTrial,
	settleTrial,
	trialSlice,
} from "./run-trial.ts";
import { atEnd, atStart, headOf, type Left } from "./run-uncommitted.ts";
import { featureTokens, usageLine } from "./run-usage.ts";
import {
	type Ended,
	Limited,
	Undelivered,
	Unsure,
	type Work as Used,
	watchTurn,
} from "./run-watch.ts";
import { normalPlaces, type Places } from "./run-week.ts";
import { WeeklyUse } from "./run-week-file.ts";
import { type Rest, restOrStop, sleep } from "./sleep.ts";
import { type Repo, readRepo } from "./status-git.ts";

const USAGE =
	"odin run [--worktree <path>] [--feature <slug>] [[--answer-to=<id>] --answer=<text>|--answer-file=<path>] [--language <name>] [--max-steps <n>] [--dry-run] [--log <file>] | odin run --questions [--log <file>]";
const MAX_STEPS = 10;

/** Where a run happens, and the seams the tests use. */
export type RunAt = {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** Prints one line as it happens. */
	readonly say: (line: string) => void;
	readonly sleep: (ms: number) => void;
	readonly now: () => number;
	/** Sleeps while the usage limit lasts, telling Ctrl+C and a broken sleep apart
	    (sleep.ts). `sleep` without it. */
	readonly wait?: (ms: number) => Rest;
	/** Told once, before anything starts, in which worktree the run works (run-copy.ts). */
	readonly worksIn?: (where: WorksIn) => void;
};

type Call = {
	readonly next: readonly string[];
	readonly answer: string | null;
	/** The id of the question it answers; null when the call names none. */
	readonly to: QuestionId | null;
	/** The id of the decision it answers (run-decision.ts), or null. */
	readonly decision: string | null;
	/** The worktree to work in, as given; null for the caller's. */
	readonly worktree: string | null;
	/** The developer's language, kept for the runs after this one; null when not given. */
	readonly language: string | null;
	/** Null when the call does not say: a night has more than a day (run-night.ts). */
	readonly maxSteps: number | null;
	readonly isDry: boolean;
};

const answerOf = (text: string | undefined, isDry: boolean): string | null => {
	if (text === undefined) return null;
	if (text.trim() === "") throw new UsageError("--answer takes the answer");
	if (isDry) throw new UsageError("--answer does not go with --dry-run");
	return text.trim();
};

/** Why `--answer-to` does not take `to`; an overlap question (run-overlap.ts) has an id
    of its own kind. */
const noIdText = (to: string): string =>
	isOverlapId(to)
		? `${to} is answered in the window's own panel, never with --answer-to: ask it with that header, then give the odin run --worktree=<path> that its stop printed`
		: `--answer-to takes the id of a question, as in ba0a70fa.4: ${to}`;

/** What `--answer-to` names: a question of a session, or a decision. */
const idGiven = (
	to: string | undefined,
	answer: string | undefined,
): Pick<Call, "to" | "decision"> => {
	if (to === undefined) return { to: null, decision: null };
	const decision = isDecisionId(to) ? to : null;
	const id = questionId(to);
	if (id === null && decision === null) throw new UsageError(noIdText(to));
	if (answer === undefined)
		throw new UsageError(
			"--answer-to goes with --answer=<text> or --answer-file=<path>",
		);
	return { to: id, decision };
};

const worktreeGiven = (
	path: string | undefined,
	to: string | undefined,
): string | null => {
	if (path === undefined) return null;
	if (path.trim() === "")
		throw new UsageError("--worktree takes the path of a worktree");
	if (to !== undefined)
		throw new UsageError(
			"--worktree does not go with --answer-to, whose id finds the worktree",
		);
	return path;
};

const OPTIONS = {
	worktree: { type: "string" },
	feature: { type: "string" },
	answer: { type: "string" },
	"answer-file": { type: "string" },
	"answer-to": { type: "string" },
	language: { type: "string" },
	questions: { type: "boolean" },
	"max-steps": { type: "string" },
	"dry-run": { type: "boolean" },
	/** Taken by copyGiven, before the rest is looked at; it goes with every call. */
	log: { type: "string" },
} as const;

/** What the call asks for: a run, or the list of the open questions. */
const parse = (args: readonly string[], cwd: string): Call | "questions" => {
	const { values: given, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const { log: _, ...values } = given;
	if (values.questions === true) {
		if (Object.keys(values).length > 1)
			throw new UsageError("--questions goes alone");
		return "questions";
	}
	return callOf({ ...values, answer: answerGiven(values, cwd) });
};

const callOf = (
	values: ReturnType<typeof parseCall<typeof OPTIONS>>["values"],
): Call => {
	const { feature, answer, "max-steps": max } = values;
	if (max !== undefined && !/^[1-9]\d{0,3}$/.test(max))
		throw new UsageError(`--max-steps takes a whole number from 1: ${max}`);
	const isDry = values["dry-run"] === true;
	return {
		next: feature === undefined ? [] : ["--feature", feature],
		answer: answerOf(answer, isDry),
		...idGiven(values["answer-to"], answer),
		worktree: worktreeGiven(values.worktree, values["answer-to"]),
		language: languageGiven(values.language),
		maxSteps: max === undefined ? null : Number(max),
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
	| "kept"
	| "nothing-changed"
	| "max-steps"
	| "interrupted"
	| "dry-run"
	| "overlap"
	| "depends";

const COLUMN = 12;

/** `42 s`, or `3 min` from two minutes on. */
const tookText = (ms: number): string => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
};

const isMainCheckout = ({ gitDir, commonDir }: Repo): boolean =>
	realPosix(gitDir) === realPosix(commonDir);

/** The answer a turn brings to its session, the question it is to, and the uncommitted
    files of others that the developer let it go over (run-uncommitted.ts). */
type Brought = {
	readonly answer: Kept | null;
	readonly asked: string | null;
	readonly allowed?: readonly string[];
};

const NOTHING: Brought = { answer: null, asked: null };

/** What a turn that ends at the usage limit gives again, and how many limits in a row
    came before it. The prompt is null for a turn followed again, whose prompt is gone. */
type Retry = {
	readonly prompt: string | null;
	readonly brought: Brought;
	readonly limits: number;
};

/** A line of the log that ends a turn. */
type TurnEnd = Extract<
	Parameters<RunLog["add"]>[0],
	{ readonly event: "ended" | "asked" }
>;

/** The longest single sleep while the run waits for a reset. */
const NAP_MS = 60_000;

/** The worktree of a run, and the caller's when that is another one. */
type Where = { readonly repo: Repo; readonly from: Repo | null };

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
	/** The caller's worktree when it is another one, else null. */
	readonly #from: Repo | null;
	/** The feature and slice that the last line was about. */
	#name: string;
	/** How many features may run at once. */
	#features = 1;
	/** How many of them near Claude's weekly usage limit. */
	readonly #week: WeeklyUse;
	/** What the turn followed last used and did. */
	#used: Used = { usage: null, hasActed: false };
	/** How many limits in a row came before the next new session. */
	#limits = 0;
	/** The stop of the session that broke off last, and how many did in a row. */
	#cut: Stopped | null = null;
	#broken = 0;
	/** How many sessions each state of each slice got in this run. */
	readonly #starts = new Map<string, number>();
	/** What `odin next` supposed for the step looked up last; empty by day. */
	#supposed: readonly string[] = [];
	/** What the next session is told of its step besides (run-step.ts Plan). */
	#told: string | null = null;
	/** The note on a renamed branch (run-renamed.ts), null for none, once looked at. */
	#renamed: string | null | undefined;

	constructor(at: RunAt, call: Call, { repo, from }: Where) {
		this.#at = at;
		this.#call = call;
		this.#repo = repo;
		this.#from = from;
		this.#name = basename(repo.root);
		this.#log = new RunLog(repo);
		const { env, now } = at;
		this.#host = new Host({ cwd: this.#repo.root, env, dir: this.#log.turns });
		const say = (text: string) =>
			this.#say({ label: this.#name, stage: "usage" }, text);
		this.#week = new WeeklyUse({ repo, env, now, say });
	}

	#plan(): Plan {
		this.#sayMerges();
		const plan = this.#planNow();
		if (plan.state === "start") this.#sayRenamed();
		this.#sayBase(plan);
		return plan;
	}

	/** The step of `odin next`, or at night the session that takes the place of a person,
	    until it had MAX_STARTS of them. */
	#planNow(): Plan {
		const { root } = this.#repo;
		this.#supposed = [];
		if (this.#night === null) return planAt(root, this.#call.next);
		const plan = planAt(root, [...this.#call.next, "--suppose-accepted"]);
		this.#supposed = plan.supposed;
		const move = this.#trial(plan) ?? nightPlan(root, plan);
		if (move.kind !== "person" && this.#hasStarts(move)) return move;
		if (plan.kind !== "person") return plan;
		// What the developer is asked supposes nothing.
		this.#supposed = [];
		const asked = planAt(root, this.#call.next);
		return asked.kind === "person" ? asked : plan;
	}

	/** What goes on when `plan` is the approval of the next slice's contract: what a slice
	    before it owes, a session that has the contract reviewed, or the slice as a trial
	    (run-trial.ts). Null when only the developer can go on. */
	#trial(plan: Plan): Plan | null {
		const { root } = this.#repo;
		const id = trialSlice(plan);
		if (id === null) return null;
		const args = ["--suppose-accepted", "--suppose-approved", id];
		const step = planAt(root, [...this.#call.next, ...args]);
		this.#supposed = step.supposed;
		const label = `${plan.feature} ${id}`;
		if (step.label !== label || isOpenTrial(root, id))
			return nightPlan(root, step);
		if (step.state !== "build-owed") return null;
		if (!isContractRead(this.#repo, this.#log.read().turns, label))
			return reviewContract(root, plan);
		return this.#call.isDry ? step : this.#openTrial(plan, id);
	}

	#openTrial(plan: Plan, id: string): Plan | null {
		const part = { label: `${plan.feature} ${id}`, stage: "trial" };
		const opened = openTrial(this.#repo.root, id);
		if ("why" in opened) {
			this.#say(part, `cannot be built as a trial: ${opened.why}`);
			return null;
		}
		this.#say(part, `its contract is not approved: built on ${opened.branch}`);
		return this.#trial(plan);
	}

	#hasStarts({ label, state, key }: Plan): boolean {
		const count = (of: string): number => this.#starts.get(of) ?? 0;
		return (
			count(`${label} ${state}`) < MAX_STARTS && count(key) < MAX_UNCHANGED
		);
	}

	#hasStarted({ label, state }: Plan): boolean {
		return this.#starts.has(`${label} ${state}`);
	}

	#countStart({ label, state, key }: Plan): void {
		for (const name of [`${label} ${state}`, key])
			this.#starts.set(name, (this.#starts.get(name) ?? 0) + 1);
	}

	/** Says once that a renamed branch hides a feature here, when it does; whether so. */
	#sayRenamed(): boolean {
		if (this.#renamed === undefined) {
			this.#renamed = renamedNote(this.#own, this.#log);
			const part = { label: this.#name, stage: "branch" };
			if (this.#renamed !== null) this.#say(part, this.#renamed);
		}
		return this.#renamed !== null;
	}

	/** How this run goes on, from where the caller stands (run-target.ts). */
	get #goOn(): GoOn {
		return goOnCommand(this.#own, this.#window, this.#call.next);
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
		this.#name = label;
		this.#at.say(`${label}: ${stage.padEnd(COLUMN)} ${text}`);
	}

	/** `text`, each line behind the feature and slice when the caller is elsewhere. */
	#named(text: string): string {
		return this.#from === null
			? text
			: text.replace(/^(?=.)/gm, () => `${this.#name}: `);
	}

	/** A question as it is printed. A decision of a feature that the call named is found
	    only with that name, so the command to answer it says it too. */
	#shown(question: Question): string {
		const { next: named } = this.#call;
		return named.length === 0 || !isDecisionId(question.id)
			? questionText(question)
			: questionText({
					...question,
					how: `Answer with ${answerTo(question.id, undefined, named)}`,
				});
	}

	#stop(
		stopped: Ending,
		{ state, next }: Pick<Plan, "state" | "next">,
		line: string,
		question: Question | null = null,
	): CommandResult {
		const id = question?.id ?? null;
		const asked = question?.asked ?? null;
		const shown = question === null ? "" : this.#shown(question);
		const kind = stopped === "dry-run" ? "DRY RUN" : "STOP";
		return {
			status: "ok",
			exitCode: stopped === "dry-run" ? 0 : 1,
			summary: line,
			data: { stopped, state, next, id, asked, steps: [...this.#steps] },
			text: this.#named(`${kind}: ${line}\n${shown}`),
			next,
		};
	}

	/** The stop that shows the questions of a session. */
	#ask(step: Step, asked: string): CommandResult {
		const id = idOf(step);
		const line = `${step.label} ${step.stage} has a question for you (id ${id}); nothing goes on until it is answered`;
		const at = { state: "asked", next: answerWith(step) };
		this.#name = step.label;
		return this.#stop("question", at, line, { id, asked });
	}

	/** What `read` says is uncommitted, for the line of the log about `step`. When git
	    cannot say, the line leaves it out and the end of a turn is noted all the same: the
	    next run then asks about files that it finds. */
	#left(
		step: Pick<Step, "label" | "stage">,
		read: () => Left | null,
	): { readonly left?: Left } {
		try {
			const left = read();
			return left === null ? {} : { left };
		} catch (error) {
			if (!(error instanceof Stopped)) throw error;
			this.#say(step, `${error.message}; the next run may ask about it`);
			return {};
		}
	}

	/** What is uncommitted at the end of the newest turn, or null when its start did not
	    say, so that nothing tells the files of others apart. */
	#leftAtEnd(): Left | null {
		const start = this.#log.newest()?.left ?? null;
		return start === null ? null : atEnd(this.#repo.root, start);
	}

	/** Notes how the turn of `step` ended; its files are not needed after that. One that
	    never reached Claude changed no file, so what its start says stands. */
	#note(step: Step, line: TurnEnd): void {
		const { tokens = null, cached = null } = this.#used.usage ?? {};
		const isLost = line.event === "ended" && line.undelivered === true;
		const left = isLost ? {} : this.#left(step, () => this.#leftAtEnd());
		this.#log.add({ ...line, tokens, cached, ...left });
		const total = featureTokens(this.#log.file, step.label);
		this.#say(step, usageLine(this.#used.usage, total));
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
				`${message}; run ${this.#goOn.words} again to start the step anew`,
				detail,
			);
		const again = answerWith(newest.step);
		return new Stopped(
			newest.asked === null
				? `${message}; your words did not reach the session: say them again with ${again}, or run ${this.#goOn.words} again`
				: `${message}; your answer did not reach the session, so its question is still open: give the answer again with ${again}`,
			detail,
		);
	}

	/** Notes the turn of `step` that ended badly with `error`; the stop for it. */
	#endedBadly(step: Step, error: Stopped): Stopped {
		if (error instanceof Unsure)
			return new Stopped(error.message, [`log: ${this.#log.file}`]);
		const { id, turn } = step;
		const outcome = error.message;
		const acted = this.#used.hasActed;
		const end = { event: "ended", id, turn, outcome, acted } as const;
		if (error instanceof Limited) {
			this.#note(step, error.isReached ? end : { ...end, undelivered: true });
			return error;
		}
		if (!(error instanceof Undelivered)) {
			this.#note(step, end);
			return error;
		}
		this.#note(step, { ...end, undelivered: true });
		return this.#afterUndelivered(step, error);
	}

	/** Keeps `answer` as the one its session got, and takes it out of the window's
	    worktree, where it would count for that worktree's feature. The panels that show
	    its question and that nobody answers any more go (run-panels.ts). */
	#handOver(step: Step, { answer, asked }: Brought): void {
		if (answer === null) return;
		const who = this.#who();
		keepAnswer(this.#repo, step.id, answer);
		if (asked === null) return;
		for (const repo of this.#checkouts) dropAskedPanels(repo, asked, who);
		if (this.#from !== null) dropAnswerTo(this.#from, asked);
	}

	/** The checkouts whose windows may show a question of this run. */
	get #checkouts(): readonly Repo[] {
		return this.#from === null ? [this.#repo] : [this.#repo, this.#from];
	}

	/** The window that answered last, and which sessions are open. */
	#who(): Who {
		const { last } = readAnswerOf(this.#window);
		const at = { cwd: this.#repo.root, env: this.#at.env };
		return {
			window: last?.session_id ?? null,
			open: () => openSessions(at),
		};
	}

	/** Waits for the end of the turn of `step`. The answer it brings counts as the
	    developer's from the moment that Claude starts on it, unless it did not arrive; it
	    is then no answer of the caller's worktree any more. */
	#watch(step: Step, { answer, asked }: Brought): Ended {
		const { sleep, now } = this.#at;
		try {
			return watchTurn({
				host: this.#host,
				turn: step,
				since: step.since,
				goOn: this.#goOn.words,
				say: (text) => this.#say(step, text),
				onStarted: () => this.#handOver(step, { answer, asked }),
				onEvent: (event) => this.#week.see(event),
				onOver: (used) => {
					this.#used = used;
				},
				sleep,
				now,
			});
		} catch (error) {
			if (isLost(error) && answer !== null)
				withdrawAnswer(this.#repo, step.id, answer);
			if (!(error instanceof Stopped)) throw error;
			const ended = this.#endedBadly(step, error);
			// Whether a session still works cannot be told, or a wait lifts it: no break-off.
			const isOther = error instanceof Unsure || error instanceof Limited;
			this.#cut = isOther ? null : ended;
			throw ended;
		}
	}

	/** Sleeps until `until`, a little at a time, so that a computer that slept counts,
	    and no longer than `until` asks however the clock goes; false when Ctrl+C ended
	    it, a Stopped when the sleep broke. */
	#waitUntil(until: number): boolean {
		const { sleep, now, wait } = this.#at;
		const rest =
			wait ??
			((ms: number): Rest => {
				sleep(ms);
				return "rested";
			});
		for (let left = until - now(); left > 0; ) {
			const nap = Math.min(left, NAP_MS);
			if (!hasRested(rest(nap), this.#goOn.words)) return false;
			left = Math.min(left - nap, until - now());
		}
		return true;
	}

	/** Takes a place again (run-limit.ts), after the usage limit or between two steps of
	    the feature whose newest turn is given; while none is free, says `full` once and
	    waits, holding none. False when Ctrl+C ended it. */
	#waitForRoom(
		{ id, turn, ...step }: Step,
		placesNow: () => Places,
		full: (places: Places) => string,
	): boolean {
		const at = (ms: number): string => new Date(ms).toISOString();
		const { sleep, now } = this.#at;
		// The pause ends now: from here on the run holds its place.
		const claim = (): void =>
			this.#log.add({ event: "paused", id, turn, until: at(now()) });
		for (let n = 0; ; n += 1) {
			// Looked at anew each time: the week may fill up, or reset, meanwhile.
			const places = placesNow();
			if (roomWithin(this.#repo, places.most, { claim, sleep })) return true;
			if (n === 0) this.#say(step, full(places));
			this.#log.add({
				event: "paused",
				id,
				turn,
				until: at(now() + MAX_WAIT_MS),
			});
			if (!this.#waitUntil(now() + NAP_MS)) return false;
		}
	}

	/** Whether `plan` was started already: a usage limit cut it off before it reached
	    Claude, or its session was interrupted. */
	#isUnderWay(plan: Plan): boolean {
		const { env } = this.#at;
		return this.#limits > 0 || interruptionOf(this.#log, plan, env) !== null;
	}

	/** Whether `plan` must wait: more features are at work than the week allows by now
	    (run-week.ts), and it is a new step. */
	#isHeld(plan: Plan): boolean {
		const { most } = this.#week.places();
		if (most >= this.#features || othersAt(this.#repo).length < most)
			return false;
		return !this.#isUnderWay(plan);
	}

	/** Waits before the step `plan` while the week leaves no place for it. True when it
	    waited: what comes next may have changed. A stop when Ctrl+C ended the wait. */
	#waitForWeek(plan: Plan): boolean | CommandResult {
		const step = this.#log.newest()?.step;
		// A run without a step yet was let start with this number (startWithin).
		if (step === undefined || !this.#isHeld(plan)) return false;
		if (this.#waitForRoom(step, () => this.#week.places(), heldLine)) {
			this.#say(step, "goes on after the wait for a place");
			return true;
		}
		const { command, words } = this.#goOn;
		return this.#stop(
			"interrupted",
			{ state: "weekly-limit", next: command },
			`stopped with Ctrl+C while waiting for a place; run ${words} again to go on`,
		);
	}

	/** Why the run stops at the limit of `step`, and how to go on. */
	#limitStop(step: Step, why: string, limited: Limited): Stopped {
		const after = `Run ${this.#goOn.words} again after that to start the step anew${goOnOf(step, limited)}`;
		return new Stopped(`${why}. ${after}`, limited.detail);
	}

	/** The stop when Ctrl+C ended the wait for the limit of `step`. */
	#interrupted(step: Step, limited: Limited): CommandResult {
		const { command, words } = this.#goOn;
		const line = `stopped with Ctrl+C while waiting for the Claude usage limit; run ${words} again after the reset to start the step anew${goOnOf(step, limited)}`;
		return this.#stop(
			"interrupted",
			{ state: "usage-limit", next: command },
			line,
		);
	}

	/** The wait at the limit of `step`; a Stopped when the run does not wait. */
	#pauseAt(
		step: Step,
		limited: Limited,
		{ prompt }: Retry,
		again: number,
	): Pause & { readonly kind: "wait" } {
		if (!limited.isReached && prompt === null)
			throw this.#limitStop(step, limited.said, limited);
		const { said, saidAt } = limited;
		const pause = pauseOf(said, this.#at.now(), again, saidAt);
		if (pause.kind === "stop") throw this.#limitStop(step, pause.why, limited);
		return pause;
	}

	/** Waits out the usage limit that ended the turn of `step`, then goes on (see the
	    header); a Stopped when it does not wait. */
	#afterLimit(
		step: Step,
		limited: Limited,
		retry: Retry,
	): CommandResult | null {
		const again = againOf(limited, retry);
		const pause = this.#pauseAt(step, limited, retry, again);
		this.#say(step, pause.line);
		const until = new Date(pause.until).toISOString();
		this.#log.add({ event: "paused", id: step.id, turn: step.turn, until });
		const places = () => normalPlaces(this.#features);
		if (
			!this.#waitUntil(pause.until) ||
			!this.#waitForRoom(step, places, fullLine)
		)
			return this.#interrupted(step, limited);
		this.#say(step, "goes on after the usage limit");
		return this.#resume(step, limited, { ...retry, limits: again + 1 });
	}

	/** The turn after the limit: CONTINUE to a session that has its prompt, else the same
	    prompt again. Null when there was no session: the run then starts the step as it
	    starts every one (#startOrResume), since the worktree may have changed meanwhile. */
	#resume(
		step: Step,
		{ isReached }: Limited,
		retry: Retry,
	): CommandResult | null {
		const { id, turn, label, stage, next, key } = step;
		const base = { label, stage, next, key };
		if (isReached) {
			const going = { ...retry, prompt: CONTINUE, brought: NOTHING };
			return this.#turn(
				{ ...base, id, turn: turn + 1 },
				CONTINUE,
				NOTHING,
				going,
			);
		}
		if (turn === 1) {
			this.#limits = retry.limits;
			return null;
		}
		const prompt = retry.prompt ?? CONTINUE;
		const again = { ...base, id, turn: turn + 1 };
		return this.#turn(again, prompt, retry.brought, retry);
	}

	/** How the turn of `step` ended; a Limited goes to #afterLimit. */
	#ending(
		step: Step,
		brought: Brought,
		retry: Retry,
	): Ended | CommandResult | null {
		try {
			return this.#watch(step, brought);
		} catch (error) {
			if (!(error instanceof Limited)) throw error;
			return this.#afterLimit(step, error, retry);
		}
	}

	/** Follows the turn of `step` to its end, and notes it: the stop when it asked. */
	#follow(
		step: Step,
		brought: Brought,
		retry: Retry = { prompt: null, brought, limits: 0 },
	): CommandResult | null {
		const { id, turn, label, next, key, since } = step;
		const ending = this.#ending(step, brought, retry);
		if (ending === null || !("asked" in ending)) return ending;
		this.#broken = 0;
		const { text } = ending;
		const { asked, isAside } =
			ending.asked === null
				? { asked: null, isAside: false }
				: asideIn(ending.asked);
		const took = tookText(this.#at.now() - since);
		const outcome = asked === null ? "finished" : "asked";
		this.#steps.push({ label, next, outcome, session: id });
		for (const line of wordLines(text)) this.#at.say(this.#named(line));
		this.#say(step, `${outcome}, ${took}`);
		if (asked !== null) {
			const aside = isAside ? ({ aside: true } as const) : {};
			this.#note(step, { event: "asked", id, turn, asked, ...aside });
			const newest = this.#log.newest();
			return newest === null
				? this.#ask(step, asked)
				: this.#askOrReply(newest, asked);
		}
		this.#note(step, { event: "ended", id, turn, outcome });
		this.#last = {
			key,
			look: `the session ended with "${plain(text)}". To answer it: ${answerWith(step)}`,
		};
		return null;
	}

	/** Starts the turn `given` with `prompt`, which brings `brought`, and follows it. */
	#turn(
		given: Omit<Step, "since">,
		prompt: string,
		brought: Brought = NOTHING,
		retry: Retry = { prompt, brought, limits: 0 },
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
		const { root } = this.#repo;
		const load = loadEnv(this.#at.env, { root, features: this.#features });
		const { answer, allowed } = brought;
		const left = this.#left(given, () =>
			atStart(root, this.#log.left(), allowed),
		);
		const step = { ...given, since: this.#at.now() };
		const rules = [this.#rulesFor(given), this.#told].filter(Boolean);
		const night = rules.length === 0 ? null : rules.join(" ");
		this.#told = null;
		const at = this.#night === null ? {} : ({ night: true } as const);
		this.#log.add({ event: "starting", ...step, answer, ...at, ...left });
		this.#host.start(step, { name, prompt, lead, language, night, load });
		return this.#follow(step, brought, retry);
	}

	/** The night that is on now, or null. */
	get #night(): Night | null {
		return nightNow(this.#repo.commonDir, this.#at.now());
	}

	/** What the session of `id` is told of the night: its rules while it is on, that it is
	    over when an earlier turn had them, else null. */
	#rulesFor({ id }: Pick<Step, "id">): string | null {
		const night = this.#night;
		if (night !== null) return nightRules(night, this.#supposed);
		const { turns } = this.#log.read();
		return turns.some((turn) => turn.step.id === id && turn.isAtNight)
			? NIGHT_OVER
			: null;
	}

	/** Gives the session of `newest`, which asked, the rules of the night in place of an
	    answer; null when the question waits for the developer (run-night.ts). The answer
	    brought is none, so nothing is kept as a human one. */
	#replyAtNight(
		newest: Newest,
	): { readonly stop: CommandResult | null } | null {
		const night = this.#night;
		const { turns } = this.#log.read();
		if (night === null || !isToReply(night, turns, newest)) return null;
		const { step, tried } = newest;
		this.#say(step, "asked while the night is on: it goes on by its rules");
		return { stop: this.#turn({ ...step, turn: tried + 1 }, NIGHT_REPLY) };
	}

	/** The stop that shows the question of `newest`, or what comes after it at night. */
	#askOrReply(newest: Newest, asked: string): CommandResult | null {
		const replied = this.#replyAtNight(newest);
		return replied === null ? this.#ask(newest.step, asked) : replied.stop;
	}

	/** The interrupted session of the step `plan`, or null (run-interrupted.ts). */
	#unfinished(plan: Plan): Unfinished | null {
		return unfinishedIn(this.#repo.root, this.#log, plan, this.#at.env);
	}

	/** Does the step `plan` with a session: a new one, or the interrupted one as the
	    developer chose; the stop that asks which while nothing was chosen. Every new
	    session starts from here, over no file of others but those the choice named. */
	#startOrResume(
		plan: Plan & { readonly kind: "agent" },
	): CommandResult | null {
		const found = this.#unfinished(plan);
		if (found === null) {
			const work = strangeWorkIn(this.#repo, this.#log, plan);
			return (
				this.#stopAtStrange(plan, work) ??
				this.#startSession(plan, work?.strange)
			);
		}
		const { turn, decision, strange: allowed } = found;
		const chosen = found.chosen ?? this.#wayAtNight(found);
		if (chosen === "anew") return this.#startSession(plan, allowed);
		if (chosen === null)
			return this.#stop(
				"person",
				{ state: INTERRUPTED, next: this.#answerTo(decision) },
				`${unfinishedText(found)}; nothing starts until you choose how the step goes on. ${waysText(found)}`,
				decision,
			);
		const step = { ...turn.step, turn: turn.tried + 1, key: plan.key };
		const why =
			found.chosen === null ? "since the night is on" : "as you chose";
		this.#say(step, `resumes its session, ${why}`);
		return this.#turn(step, RESUME, { ...NOTHING, allowed });
	}

	/** How the step of an interrupted session goes on at night, which its question
	    recommends too: the same session, or a new one when that is gone. Null by day, and
	    beside files that may be another window's: those are the developer's to judge. */
	#wayAtNight({ isResumable, strange, turn }: Unfinished) {
		if (this.#night === null || strange.length > 0) return null;
		if (isResumable) return "resume";
		const { label, stage } = turn.step;
		this.#recordAtNight(label, {
			what: `The session of ${label} ${stage} broke off, and its transcript is gone`,
			took: "a new session does the whole step",
			instead: ["leave the step for you"],
			why: "the night goes on, and uncommitted files stay as they are",
			undo: "the work of the new session",
		});
		return "anew";
	}

	/** Records a choice of procedure that the run itself takes at night. */
	#recordAtNight(
		label: string,
		told: Pick<Choice, "what" | "took" | "instead" | "why" | "undo">,
	): void {
		const [feature = "", slice = ""] = label.split(" ");
		const { commonDir, root, facts } = readRepo(this.#repo.root);
		const { branch } = facts;
		const at = { feature, slice, branch, commit: headOf(root) };
		addChoice(commonDir, { kind: "procedure", ...at, ...told });
	}

	#answerTo({ id }: Decision): string {
		return answerTo(id, undefined, this.#call.next);
	}

	/** The stop before a new session for `plan` goes over `found`, the uncommitted files
	    that are not the run's own, or null when there are none or the developer let it. */
	#stopAtStrange(plan: Plan, found: StrangeWork | null): CommandResult | null {
		if (found === null || found.isAllowed) return null;
		const { strange, decision } = found;
		const what = strangeText(strange.length);
		if (this.#call.isDry)
			return this.#stop(
				"dry-run",
				{ state: UNCOMMITTED, next: plan.next },
				`${what}. Before ${plan.next} starts, odin run asks you first whether to go on over it, and takes that choice only from a Claude window`,
			);
		return this.#stop(
			"person",
			{ state: UNCOMMITTED, next: this.#answerTo(decision) },
			`${what}; nothing starts until you choose, in a Claude window, to go on over it, or the work is committed`,
			decision,
		);
	}

	#startSession(
		plan: Plan & { readonly kind: "agent" },
		allowed: readonly string[] = [],
	): CommandResult | null {
		if (isMainCheckout(this.#repo))
			throw new Stopped(
				"odin run needs a linked worktree, so that its sessions do not edit the files you work on in the main checkout. Make one with git worktree add, and run odin run there",
			);
		const { label, stage, key, next } = plan;
		const step = { id: randomUUID(), turn: 1, label, stage, next, key };
		const told = this.#hasStarted(plan) ? null : nightChoice(plan);
		if (told !== null) this.#recordAtNight(label, told);
		this.#countStart(plan);
		this.#told = plan.told ?? null;
		const limits = this.#limits;
		this.#limits = 0;
		if (limits === 0) this.#say(step, "started");
		const brought = { ...NOTHING, allowed };
		return this.#turn(step, next, brought, { prompt: next, brought, limits });
	}

	#runCommand(plan: Plan & { readonly kind: "command" }): null {
		const { label, name, command, args, key, next } = plan;
		const part = { label, stage: name };
		this.#say(part, "running");
		let result: CommandResult;
		try {
			// Its tests run as a session's do: with the limit, below normal priority.
			const { root } = this.#repo;
			const load = loadEnv(process.env, { root, features: this.#features });
			result = withEnv(load, () => command.run(args, { cwd: root }));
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
			? this.#startOrResume(plan)
			: this.#runCommand(plan);
	}

	/** Whether `odin next` still gives the step of `turn`, before an answer is sent to it. */
	#isNext(turn: Newest): boolean {
		try {
			return isStepOf(planIn(this.#repo, this.#repo.root), turn);
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			const detail = error instanceof Stopped ? error.detail : [];
			throw new Stopped(`${why}; nothing was sent`, detail);
		}
	}

	/** Gives the answer to the session it is for (run-fleet.ts), and follows it. */
	#answer(answer: string): CommandResult | null {
		const now = this.#at.now();
		const isNext = (turn: Newest) => this.#isNext(turn);
		const { words: goOn } = this.#goOn;
		const at = { repo: this.#repo, log: this.#log, isNext, goOn };
		const { step, asked, askedAt, tried } = checkAnswer(at, this.#call.to, now);
		this.#say(step, "goes on with your answer");
		return this.#turn(
			{ ...step, turn: tried + 1 },
			answerPrompt(answer),
			asked === null
				? NOTHING
				: { answer: answerRecord({ asked, askedAt, answer, now }), asked },
		);
	}

	/** Whether the session of `step` may be left (run-past.ts). */
	#isPast(step: Step): boolean {
		const { root } = this.#repo;
		const args = this.#call.next;
		const now = this.#at.now();
		return isPast({ root, args, host: this.#host, now }, step);
	}

	/** What the newest session needs before anything may start: the answer it gets, the
	    question it has, or to be followed to its end, unless it may be left. */
	#takeUp(): CommandResult | null {
		const { answer } = this.#call;
		return answer === null ? this.#takeUpNewest() : this.#answer(answer);
	}

	#takeUpNewest(): CommandResult | null {
		const newest = this.#log.newest();
		if (newest === null || newest.ended !== null) return null;
		const { step, asked } = newest;
		if (asked !== null) return this.#askOrReply(newest, asked);
		if (this.#isPast(step)) {
			const { id, turn } = step;
			this.#say(step, "is over, and its slice was accepted since");
			this.#note(step, { event: "ended", id, turn, outcome: "finished" });
			return null;
		}
		this.#say(step, "following it again");
		return this.#follow(step, { answer: newest.answer, asked: null });
	}

	/** The stop for a decision, with its id. A dry run leaves nothing to answer. */
	#askPerson(plan: Plan & { readonly kind: "person" }): CommandResult {
		const decision = this.#call.isDry
			? null
			: askNow(this.#repo, plan, this.#window);
		if (decision?.state === NIGHT_CHOICE)
			return this.#stop(
				"person",
				{ state: NIGHT_CHOICE, next: this.#answerTo(decision) },
				`${plan.label}: the night took a product choice, and it waits for you before anything of it is approved or accepted`,
				decision,
			);
		return this.#stop("person", plan, plan.decision, decision);
	}

	/** The stop before `plan`, or null when the run goes on with it. */
	#stopBefore(plan: Plan): CommandResult | null {
		const { next } = plan;
		this.#name = plan.label;
		if (plan.kind === "person") return this.#askPerson(plan);
		const isAgain =
			this.#night !== null && plan.kind === "agent" && this.#hasStarts(plan);
		if (this.#last?.key === plan.key && !isAgain)
			return this.#stop(
				"nothing-changed",
				plan,
				`nothing changed: odin next still says ${next}; ${plan.owes ?? this.#last.look}`,
			);
		if (plan.kind === "agent" && this.#night !== null && !this.#hasStarts(plan))
			return this.#stop(
				"nothing-changed",
				plan,
				`${MAX_STARTS} sessions of this night were at ${plan.label} (${plan.state}) and did not settle it; next is still ${next}`,
			);
		const ran = this.#steps.length;
		const most = this.#night === null ? MAX_STEPS : NIGHT_STEPS;
		if (ran < (this.#call.maxSteps ?? most)) return null;
		return this.#stop(
			"max-steps",
			plan,
			`${ran} step${ran === 1 ? "" : "s"} ran (--max-steps); next is ${next}`,
		);
	}

	/** What a run would do first. */
	dry(): CommandResult {
		this.#advise();
		const newest = this.#log.newest();
		if (newest !== null && newest.ended === null) {
			const { step, asked } = newest;
			if (asked !== null) return this.#ask(step, asked);
			if (!this.#isPast(step))
				return this.#stop(
					"dry-run",
					{ state: "at-work", next: step.next },
					`would follow the session of ${step.label} ${step.stage} again`,
				);
		}
		const plan = this.#plan();
		const stop = this.#stopBefore(plan);
		return stop ?? this.#dryStep(plan);
	}

	/** What a run would do with the step `plan`, or ask before it. */
	#dryStep(plan: Plan): CommandResult {
		const found = this.#unfinished(plan);
		if (found !== null && found.chosen !== "anew")
			return this.#stop(
				"dry-run",
				{ state: INTERRUPTED, next: plan.next },
				wouldText(found),
			);
		const work =
			found === null ? strangeWorkIn(this.#repo, this.#log, plan) : null;
		const how =
			plan.kind === "agent" ? "would start a session with" : "would run";
		return (
			this.#stopAtStrange(plan, work) ??
			this.#stop("dry-run", plan, `${how} ${plan.next}`)
		);
	}

	/** Says how many features are worth running, when a window starts one of them. */
	#advise(): void {
		if (this.#from === null || this.#call.answer !== null) return;
		for (const line of adviceOf(mainOf(this.#repo) ?? this.#repo.root))
			this.#say({ label: this.#name, stage: "advice" }, line);
	}

	get #own(): string {
		return realPosix(this.#repo.root);
	}

	/** Says what changed beside the other features at work since a contract was approved
	    or a slice accepted here (run-overlap-watch.ts). It stops nothing. */
	#sayMerges(): void {
		if (this.#call.isDry) return;
		const part = { label: this.#name, stage: "overlap" };
		try {
			const at = { own: this.#own, folder: this.#log.root };
			for (const line of watchRun(this.#repo, at)) this.#say(part, line);
		} catch (error) {
			this.#say(part, `the pair check cannot be told: ${String(error)}`);
		}
	}

	/** The stop before a feature's first step beside features at work that it needs, or
	    that share files with it; null when it may start (run-overlap.ts). A call that
	    brings an answer, or a worktree whose run was let go once, alone or not, is past
	    its start (markStarted). */
	#gate(): CommandResult | null {
		if (this.#call.answer !== null) return null;
		const { root } = this.#log;
		const own = this.#own;
		const feature = featureAt(own);
		const isHidden = feature === null && this.#sayRenamed();
		if (isStarted(root, feature)) return null;
		const gate = gateStart(this.#repo, {
			own,
			others: runningPaths(this.#repo),
			window: this.#window,
			now: this.#at.now(),
		});
		if (gate.kind === "ask") this.#sayLate(gate.id);
		if (gate.kind !== "go")
			return overlapStop(gate, {
				name: this.#name,
				own,
				named: (text) => this.#named(text),
			});
		const part = { label: this.#name, stage: "overlap" };
		for (const line of gate.lines) this.#say(part, line);
		// The mark that is there may be all that names the feature a renamed branch hides.
		if (!isHidden) markStarted(root, feature);
		this.#dropOverlaps();
		return null;
	}

	/** Removes the overlap panels that are over, now that the feature started. */
	#dropOverlaps(): void {
		const who = this.#who();
		for (const repo of this.#checkouts) dropOverlapPanels(repo, who);
	}

	/** The checkout whose hook keeps the developer's answers. */
	get #window(): Repo {
		return this.#from ?? this.#repo;
	}

	/** Says why the overlap question `id` is asked again when the window's last answer to
	    it lets the run start: it is too old. */
	#sayLate(id: string): void {
		const { last } = readAnswerOf(this.#window);
		const question = last?.questions.find(({ header }) => header === id);
		if (last === undefined || question?.answer !== START_ANYWAY) return;
		this.#say(
			{ label: this.#name, stage: "overlap" },
			`"${START_ANYWAY}" ${lateText(last)}: the question is asked again`,
		);
	}

	/** Goes from step to step until one of them stops it. */
	#walk(): CommandResult {
		let stop = this.#orLater(() => this.#takeUp());
		while (stop === null) {
			const plan = this.#plan();
			stop = this.#stopBefore(plan);
			if (stop === null && plan.kind !== "person")
				stop = this.#orLater(() => this.#doInPlace(plan));
		}
		return stop;
	}

	/** What `act` gives. At night a session that broke off ends the run only the
	    MAX_BROKEN-th time in a row: else the run waits, and goes on with that session. */
	#orLater(act: () => CommandResult | null): CommandResult | null {
		try {
			return act();
		} catch (error) {
			const cut = this.#cut;
			const step = this.#log.newest()?.step;
			if (cut === null || error !== cut || step === undefined) throw error;
			this.#broken += 1;
			if (this.#night === null || this.#broken >= MAX_BROKEN) throw error;
			const why = plain(cut.message).replace(/; run odin run .*$/, "");
			this.#say(step, `${why}; the night tries again in 10 min`);
			if (!this.#waitUntil(this.#at.now() + BROKEN_WAIT_MS)) throw error;
			return this.#orLater(() => this.#takeUpNewest());
		}
	}

	/** Does the step `plan` when the week leaves a place for it. After a wait it does
	    nothing, and the step is looked up again. */
	#doInPlace(plan: Plan & Work): CommandResult | null {
		const held = this.#waitForWeek(plan);
		if (held === false) return this.#do(plan);
		return held === true ? null : held;
	}

	/** Ends the wait that a run which was stopped meanwhile left in the log: this one works,
	    and must count as one that does (run-limit.ts). */
	#endPause(): void {
		const now = this.#at.now();
		if ((this.#log.pausedUntil() ?? 0) <= now) return;
		const step = this.#log.newest()?.step;
		if (step === undefined) return;
		const { id, turn } = step;
		const until = new Date(now).toISOString();
		this.#log.add({ event: "paused", id, turn, until });
	}

	/** Tells the log, if any, how the run goes on when it is cut off. */
	#tellPlace(): void {
		const { root, commonDir, gitDir } = this.#repo;
		const repo = { root, commonDir, gitDir };
		this.#at.worksIn?.({ repo, goOn: this.#goOn.words });
	}

	/** The run, under the worktree's lock. */
	live(): CommandResult {
		stepBack();
		this.#tellPlace();
		this.#features = maxFeatures(this.#repo);
		this.#week.ask();
		// One that was started before may go on; it waits between its steps (#waitForWeek).
		const isNew = this.#log.read().turns.length === 0;
		const { most, why, until } = isNew
			? this.#week.places()
			: normalPlaces(this.#features);
		const lock = startWithin(this.#repo, most, {
			take: () => this.#lock(),
			sleep: this.#at.sleep,
			why,
			until,
		});
		const { language } = this.#call;
		try {
			this.#endPause();
			this.#advise();
			if (language !== null)
				keepLanguage(this.#log.root, this.#repo.gitDir, language);
			for (const line of settleTrial(this.#repo.root))
				this.#say({ label: this.#name, stage: "trial" }, line);
			const result = this.#gate() ?? this.#walk();
			return { ...result, diagnostics: lock.diagnostics };
		} catch (error) {
			if (!(error instanceof Stopped)) throw error;
			if (this.#from !== null)
				this.#at.say(this.#named(`STOP: ${error.message}`));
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

/** How many times in a row the limit came right after going on: a turn in which the
    model answered starts the count anew. */
const againOf = ({ isReached }: Limited, { limits }: Retry): number =>
	limits > 0 && !isReached ? limits : 0;

/** The line of a run whose limit reset while no place is free. */
const fullLine = ({ most, why }: Places): string =>
	`the usage limit has reset, but ${featuresRun(most)} already and ${why}; it goes on when one stops. Stop with Ctrl+C.`;

/** The line of a run that waits between two steps. */
const heldLine = ({ most, why, until }: Places): string => {
	const [busy, when] =
		until === null
			? [`${featuresRun(most)} already and `, "when there is a place"]
			: ["", `at ${until}`];
	return `${busy}${why}; its last step is done, and the next one starts ${when}. Stop with Ctrl+C.`;
};

/** True when a nap rested, false when Ctrl+C ended it; a Stopped when it broke, which
    is never taken for Ctrl+C and says to go on with `goOn`. */
const hasRested = (rest: Rest, goOn: string): boolean => {
	if (rest === "rested" || rest === "interrupted") return rest === "rested";
	throw new Stopped(
		`the wait for the Claude usage limit could not sleep: ${rest.broken}; run ${goOn} again after the reset`,
	);
};

/** How the session of `step` may go on after the limit, when it has its prompt. */
const goOnOf = (step: Step, { isReached }: Limited): string =>
	isReached
		? `${ASKS_FIRST}, or ${answerWith(step, "go on")} to let the same session go on`
		: "";

/** `the session 3f9a1c2e of alpha s1 implement was interrupted (exit 1)`. */
const unfinishedText = (found: Unfinished): string => {
	const { turn, why, isResumable, strange } = found;
	const { id, label, stage } = turn.step;
	const gone = isResumable
		? ""
		: ", and cannot be resumed: its transcript is gone";
	const others = strange.length === 0 ? "" : `; ${strangeText(strange.length)}`;
	return `the session ${id.slice(0, 8)} of ${label} ${stage} was interrupted (${why})${gone}${others}`;
};

/** The commands for both ways on. Only the hook of a Claude window sees that the developer
    chose to start anew. */
const waysText = ({ turn, isResumable }: Unfinished): string => {
	const resume = isResumable
		? `To resume it: ${answerWith(turn.step, "go on")}. `
		: "";
	return `${resume}To start the step anew: odin run asks you first, and takes that choice only from a Claude window`;
};

/** What a run would do about an interrupted session that is not to start anew. */
const wouldText = (found: Unfinished): string => {
	const { chosen, turn } = found;
	if (chosen === "resume")
		return `would resume the session ${turn.step.id.slice(0, 8)} of ${turn.step.label} ${turn.step.stage}, as you chose`;
	return `${unfinishedText(found)}. ${waysText(found)}`;
};

/** Whether what a turn brought never reached Claude. */
const isLost = (error: unknown): boolean =>
	error instanceof Undelivered ||
	(error instanceof Limited && !error.isReached);

/** The worktree in which the call works, for a caller in `here`. */
const placeOf = (at: RunAt, here: Repo, { to, worktree }: Call): Where => {
	const given = worktree === null ? null : { path: worktree, cwd: at.cwd };
	const path = targetOf(here, { to, worktree: given });
	if (path === realPosix(here.root)) return { repo: here, from: null };
	if (to !== null) at.say(`${to.text} is in ${path}`);
	return { repo: readRepo(path), from: here };
};

type Answered = {
	readonly id: string;
	/** The feature as the call names it: `--feature <slug>`, or nothing. */
	readonly named: readonly string[];
	readonly given: string;
	readonly now: number;
	readonly env: NodeJS.ProcessEnv;
};

/** What is said once an answer is kept (keepDecision), where `goOn` goes on, and what
    comes next. */
const keptWords = (
	{ path, decision, choice, earlier }: ReturnType<typeof keepDecision>,
	{ command: next, words }: GoOn,
): {
	readonly summary: string;
	readonly text: string;
	readonly next: string;
} => {
	const { id, label, state } = decision;
	const isNight = state === NIGHT_CHOICE;
	const isOurs = isNight || isCarriedOut(state);
	if (isNight && !isRuling(decision, choice)) {
		const summary = `${label}: "${choice}" neither keeps the choice of the night nor turns it round, so ${id} is still open, and odin run asks it again`;
		return { summary, text: `NO CHOICE: ${summary}\n`, next };
	}
	if (isToFinish(decision, choice)) {
		const summary = `${label}: as the developer chose, nothing starts in ${path}; odin run asks again while that work is uncommitted`;
		return {
			summary,
			text: `STOPPED: ${summary}\n`,
			next: `none (the developer finishes the uncommitted work in ${path} first)`,
		};
	}
	if (!isNight && isOurs && wayOf(decision, choice) === null) {
		const summary = `${label}: "${choice}" does not say how the step goes on, so ${id} is still open, and odin run asks it again`;
		return { summary, text: `NO CHOICE: ${summary}\n`, next };
	}
	const then = isOurs
		? `Go on with ${words}, which does it`
		: `Carry it out now, then go on with ${words}`;
	const instead =
		earlier === null
			? ""
			: `; it takes the place of the earlier "${earlier}", so tell the developer if that is a surprise`;
	const summary = `${label}: the answer to ${id} is kept for ${path}: ${choice}${instead}`;
	return { summary, text: `KEPT: ${summary}\n${then}\n`, next };
};

/** Keeps the answer to a decision. What it decides is for the caller to carry out, but
    for how a step goes on, which the next run takes up as it was chosen. */
const keep = (here: Repo, answered: Answered): CommandResult => {
	const { id, named } = answered;
	const kept = keepDecision(here, answered);
	const { state } = kept.decision;
	const goOn = goOnCommand(kept.path, here, named);
	const { summary, text, next } = keptWords(kept, goOn);
	return {
		status: "ok",
		exitCode: 0,
		summary,
		data: { stopped: "kept", state, next, id, asked: null, steps: [] },
		text,
		next,
	};
};

const perform = (args: readonly string[], at: RunAt): CommandResult => {
	const call = parse(args, at.cwd);
	if (at.env.ODIN_RUN === "1")
		throw new Stopped(
			"this session was started by odin run, which goes on by itself when the session ends: do not start another one here",
		);
	const here = readRepo(at.cwd);
	if (call === "questions")
		return rememberStarts(() => listQuestions(here, at.now(), at.env));
	const { decision: id, answer: given, next: named } = call;
	if (id !== null && given !== null)
		return keep(here, { id, named, given, now: at.now(), env: at.env });
	const run = new Run(at, call, placeOf(at, here, call));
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

const TEXT = schema.string();

const RUN_SCHEMA = schema.object({
	stopped: schema.oneOfValues([
		"person",
		"question",
		"kept",
		"nothing-changed",
		"max-steps",
		"interrupted",
		"dry-run",
		"overlap",
		"depends",
	]),
	state: TEXT,
	next: TEXT,
	/** The id of the question or the decision, for --answer-to; null without one. */
	id: schema.oneOf(TEXT, schema.null()),
	/** What is asked: the input of AskUserQuestion as JSON. */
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
	run: (args, { cwd, onEnd }) => {
		const print = (line: string) => void process.stderr.write(`${line}\n`);
		const copy = copyGiven(args, { cwd, tell: print });
		if (copy !== undefined) onEnd?.(copy.end);
		return runFeature(args, {
			cwd,
			env: process.env,
			say: (line) => {
				print(line);
				copy?.add(`${line}\n`);
			},
			sleep,
			now: Date.now,
			wait: restOrStop,
			...(copy === undefined ? {} : { worksIn: copy.worksIn }),
		});
	},
};
