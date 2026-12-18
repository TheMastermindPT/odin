// run.ts: `odin run [--feature <slug>] [--max-steps <n>] [--dry-run]`, which moves this
// worktree's feature from step to step until a person is needed. It asks `odin next` what
// comes, does that one step, and asks again; run-step.ts says what may start at all:
//   command   the odin command runs here, in this process;
//   agent     one background Claude session gets the skill call as its prompt
//             (run-host.ts), and the run waits until it finished (run-watch.ts);
//   person    it stops and says the decision.
// It never approves, accepts, answers, pushes or opens a pull request, and it never judges
// a step by what a session says: only `odin next` reads the records again. The same answer
// twice means the step recorded nothing, so it stops (`nothing changed`).
//
// One run per worktree (the lock), and one session: what it started is in run-log.ts, and
// before every start it looks at the newest one. If that still works, or works again
// because the developer opened it, it is watched, and no second one starts. Ctrl+C ends only the run: its session is
// Claude Code's, and goes on; how to open or stop it is printed when it starts.
//
// A session starts only in a linked worktree: Claude Code moves a background session of a
// main checkout into a new worktree before its first edit, where its work would not be on
// this branch.
//
// The lines of a run go to stderr as they happen; stdout gets one `STOP: ` line at the
// end, or the envelope with --get or when it is broken. Exit 0: a dry run that could go on.
// Exit 1: a person decides, nothing changed, or --max-steps. Exit 2: broken.
//
// Importable: runCommand, runFeature, RunAt.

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
import { Host, NotStarted } from "./run-host.ts";
import { type Newest, type Pending, RunLog } from "./run-log.ts";
import { type Plan, planOf, Stopped, type Work } from "./run-step.ts";
import { isAtWork, POLL_MS, Watch } from "./run-watch.ts";
import { type Repo, readRepo } from "./status-git.ts";

const USAGE = "odin run [--feature <slug>] [--max-steps <n>] [--dry-run]";
const MAX_STEPS = 10;

/** Where a run happens, and the seams the tests use. */
export type RunAt = {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** Prints one line as it happens. */
	readonly say: (line: string) => void;
	readonly sleep: (ms: number) => void;
	/** How long `claude --bg` may take, when not the default (run-host.ts). */
	readonly startMs?: number | undefined;
};

type Call = {
	readonly next: readonly string[];
	readonly maxSteps: number;
	readonly isDry: boolean;
};

const parse = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, {
		feature: { type: "string" },
		"max-steps": { type: "string" },
		"dry-run": { type: "boolean" },
	});
	requirePositionals(positionals, 0, "nothing");
	const { feature, "max-steps": max = String(MAX_STEPS) } = values;
	if (!/^[1-9]\d{0,3}$/.test(max))
		throw new UsageError(`--max-steps takes a whole number from 1: ${max}`);
	return {
		next: feature === undefined ? [] : ["--feature", feature],
		maxSteps: Number(max),
		isDry: values["dry-run"] === true,
	};
};

type Done = {
	readonly label: string;
	readonly next: string;
	readonly outcome: string;
	/** The short id of its session, or null for a command. */
	readonly session: string | null;
};

type Ending = "person" | "nothing-changed" | "max-steps" | "dry-run";

const COLUMN = 12;

/** `42 s`, or `3 min` from two minutes on; "" when the start is not known. */
const tookText = (startedAt: number): string => {
	const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
	if (Number.isNaN(seconds)) return "";
	return seconds < 120 ? `, ${seconds} s` : `, ${Math.round(seconds / 60)} min`;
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

	constructor(at: RunAt, call: Call) {
		this.#at = at;
		this.#call = call;
		this.#repo = readRepo(at.cwd);
		const { env, sleep, startMs } = at;
		this.#host = new Host({ cwd: this.#repo.root, env, sleep, startMs });
		this.#log = new RunLog(this.#repo);
	}

	#plan(): Plan {
		const result = nextCommand.run(this.#call.next, { cwd: this.#repo.root });
		return planOf(toEnvelope(nextCommand, result));
	}

	/** Prints a line about the part `what` (a stage or command) of the work `label`. */
	#say(label: string, what: string, text: string): void {
		this.#at.say(`${label}: ${what.padEnd(COLUMN)} ${text}`);
	}

	#stop(
		stopped: Ending,
		{ state, next }: Pick<Plan, "state" | "next">,
		line: string,
	): CommandResult {
		return {
			status: "ok",
			exitCode: stopped === "dry-run" ? 0 : 1,
			summary: line,
			data: { stopped, state, next, steps: [...this.#steps] },
			text: `${stopped === "dry-run" ? "DRY RUN" : "STOP"}: ${line}\n`,
			next,
		};
	}

	/** Waits for the session of `step` and notes how it ended. */
	#watch(step: Pending & { readonly id: string }): void {
		const { id, label, stage, next } = step;
		const session = new Watch({
			host: this.#host,
			id,
			commonDir: this.#repo.commonDir,
			say: (text) => this.#say(label, stage, text),
			sleep: this.#at.sleep,
			ended: (outcome) => this.#log.add({ event: "ended", id, outcome }),
		}).run();
		this.#say(label, stage, `finished${tookText(session.startedAt)}`);
		this.#steps.push({ label, next, outcome: "finished", session: id });
		this.#last = {
			key: step.key,
			look: `read what happened with claude attach ${id}`,
		};
	}

	#startSession(plan: Plan & { readonly kind: "agent" }): void {
		if (isMainCheckout(this.#repo))
			throw new Stopped(
				`odin run needs a linked worktree: Claude Code moves a background session of a main checkout into a worktree of its own before it edits, so its work would not be on ${this.#repo.facts.branch}. Make one with git worktree add, and run odin run there`,
			);
		const { label, stage, key, next } = plan;
		const name = `odin ${label} ${stage}`;
		const step = { since: Date.now(), name, label, stage, next, key };
		this.#say(label, stage, "starting a session");
		this.#log.add({ event: "starting", ...step });
		const id = this.#started(name, next);
		const started = { ...step, id };
		this.#log.add({ event: "started", ...started });
		this.#say(label, stage, `started (claude attach ${id})`);
		this.#at.say(
			`Ctrl+C ends only odin run; the session goes on: claude attach ${id} opens it, claude stop ${id} stops it`,
		);
		this.#at.sleep(POLL_MS);
		this.#watch(started);
	}

	/** The id of a new session; only a start that surely made none is noted as such. */
	#started(name: string, prompt: string): string {
		try {
			return this.#host.start({ name, prompt, log: this.#log.startLog });
		} catch (error) {
			if (error instanceof NotStarted)
				this.#log.add({ event: "ended", outcome: "not started" });
			throw error;
		}
	}

	#runCommand(plan: Plan & { readonly kind: "command" }): void {
		const { label, name, command, args, key, next } = plan;
		this.#say(label, name, "running");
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
		this.#say(label, name, outcome);
		this.#steps.push({ label, next, outcome, session: null });
		this.#last = {
			key,
			look: "the command above recorded nothing that moves it on",
		};
	}

	#do(plan: Plan & Work): void {
		if (plan.kind === "agent") this.#startSession(plan);
		else this.#runCommand(plan);
	}

	/** The newest session of this worktree, its id null when it is not listed. One no run
	    saw end is at work as long as it is listed. */
	#look(): {
		readonly step: Newest;
		readonly id: string | null;
		readonly isAtWork: boolean;
	} | null {
		const step = this.#log.newest();
		if (step === null) return null;
		const id = step.id ?? this.#host.named(step);
		const session = id === null ? null : this.#host.read(id);
		if (session === null) return { step, id: null, isAtWork: false };
		const isOpen = step.ended === null;
		return {
			step,
			id,
			isAtWork: isOpen || isAtWork(session, this.#repo.commonDir),
		};
	}

	/** Watches the newest session when it is at work; true when it did. */
	#takeUp(): boolean {
		const found = this.#look();
		if (found === null) return false;
		const { ended, ...step } = found.step;
		const { id } = found;
		if (found.isAtWork && id !== null) {
			this.#say(step.label, step.stage, `watching again (claude attach ${id})`);
			this.#log.add({ event: "started", ...step, id });
			this.#watch({ ...step, id });
			return true;
		}
		if (ended === null) this.#noteGone(step);
		return false;
	}

	/** Notes a session that no run saw end and that is not listed: the records decide; if
	    they did not move either, this run stops, and only a further one starts the step
	    again, once the developer was told to look. */
	#noteGone({ id, name, label, stage, key }: Pending): void {
		const missing = `session ${id ?? `"${name}"`} is not listed`;
		this.#log.add({ event: "ended", id: id ?? name, outcome: "gone" });
		this.#say(label, stage, `${missing}; going by the records`);
		this.#last = {
			key,
			look: `${missing}. Check with claude agents that none works on it, then run odin run again to start the step anew`,
		};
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
		const found = this.#look();
		const plan = this.#plan();
		if (found?.isAtWork)
			return this.#stop(
				"dry-run",
				plan,
				`would watch session ${found.id} of ${found.step.label} ${found.step.stage} again`,
			);
		const stop = this.#stopBefore(plan);
		if (stop !== null) return stop;
		const how =
			plan.kind === "agent" ? "would start a session with" : "would run";
		return this.#stop("dry-run", plan, `${how} ${plan.next}`);
	}

	/** Goes from step to step, once the newest session is not at work. */
	#walk(): CommandResult {
		this.#takeUp();
		for (;;) {
			const plan = this.#plan();
			const stop = this.#stopBefore(plan);
			if (stop !== null) return stop;
			if (plan.kind === "agent" && this.#takeUp()) continue;
			if (plan.kind !== "person") this.#do(plan);
		}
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
		"Move this worktree's feature from step to step, each in a fresh Claude session, until a person decides.",
	usage: USAGE,
	judges: false,
	dataSchema: schema.object({
		stopped: schema.oneOfValues([
			"person",
			"nothing-changed",
			"max-steps",
			"dry-run",
		]),
		state: TEXT,
		next: TEXT,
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
		}),
};
