// run-shift.ts: the night of one `odin run` (run.ts): what it does next while `odin night` is
// on, and how often it tried already. The rules and the limits are run-night.ts's, the
// trial slice run-trial.ts's. By day `plan` is what `odin next` says, and the rest does
// nothing.
//
// Importable: NightShift.

import { addChoice, type Choice } from "./night-choices.ts";
import { isContractRead } from "./run-contract-read.ts";
import { planAt, type Unfinished } from "./run-decision.ts";
import type { Newest, RunLog, Step } from "./run-log.ts";
import {
	isToReply,
	MAX_BROKEN,
	MAX_STARTS,
	MAX_UNCHANGED,
	NIGHT_OVER,
	type Night,
	nightChoice,
	nightNow,
	nightPlan,
	nightRules,
	reviewContract,
} from "./run-night.ts";
import type { Plan } from "./run-step.ts";
import { isOpenTrial, openTrial, trialSlice } from "./run-trial.ts";
import { headOf } from "./run-uncommitted.ts";
import { type Repo, readRepo } from "./status-git.ts";

type Run = {
	readonly repo: Repo;
	readonly log: RunLog;
	/** The feature as the call names it: `--feature <slug>`, or nothing. */
	readonly named: readonly string[];
	readonly isDry: boolean;
	readonly now: () => number;
	readonly say: (part: Pick<Step, "label" | "stage">, text: string) => void;
};

type Told = Pick<Choice, "what" | "took" | "instead" | "why" | "undo">;

export class NightShift {
	readonly #run: Run;
	/** How many sessions each state of each slice got in this run. */
	readonly #starts = new Map<string, number>();
	/** How many sessions in a row broke off. */
	#broken = 0;
	/** What `odin next` supposed for the step looked up last; empty by day. */
	#supposed: readonly string[] = [];
	/** What the next session is told of its step besides (run-step.ts Plan). */
	#told: string | null = null;

	constructor(run: Run) {
		this.#run = run;
	}

	/** The night that is on now, or null. */
	get night(): Night | null {
		return nightNow(this.#run.repo.commonDir, this.#run.now());
	}

	#planAt(...supposed: readonly string[]): Plan {
		const { repo, named } = this.#run;
		const plan = planAt(repo.root, [...named, ...supposed]);
		this.#supposed = plan.supposed;
		return plan;
	}

	/** The step of `odin next`, or at night the session that takes the place of a person,
	    until it had its share of them. */
	plan(): Plan {
		if (this.night === null) return this.#planAt();
		const plan = this.#planAt("--suppose-accepted");
		const move = this.#trial(plan) ?? nightPlan(this.#run.repo.root, plan);
		if (move.kind !== "person" && this.hasStarts(move)) return move;
		if (plan.kind !== "person") return plan;
		// What the developer is asked supposes nothing.
		const asked = this.#planAt();
		return asked.kind === "person" ? asked : plan;
	}

	/** What goes on when `plan` is the approval of the next slice's contract: what a slice
	    before it owes, a session that has the contract reviewed, or the slice as a trial
	    (run-trial.ts). Null when only the developer can go on. */
	#trial(plan: Plan): Plan | null {
		const { repo, log, isDry } = this.#run;
		const { root } = repo;
		const id = trialSlice(plan);
		// A product choice that they turned round comes before the work on it.
		if (id === null || plan.choices.turned.length > 0) return null;
		const step = this.#planAt(
			"--suppose-accepted",
			...["--suppose-approved", id],
		);
		const label = `${plan.feature} ${id}`;
		if (step.label !== label || isOpenTrial(root, id))
			return nightPlan(root, step);
		if (step.state !== "build-owed") return null;
		if (!isContractRead(repo, log.read().turns, label))
			return reviewContract(root, plan);
		return isDry ? step : this.#openTrial(plan, id);
	}

	#openTrial(plan: Plan, id: string): Plan | null {
		const { repo, say } = this.#run;
		const part = { label: `${plan.feature} ${id}`, stage: "trial" };
		const opened = openTrial(repo.root, id);
		if ("why" in opened) {
			say(part, `cannot be built as a trial: ${opened.why}`);
			return null;
		}
		say(part, `its contract is not approved: built on ${opened.branch}`);
		return this.#trial(plan);
	}

	/** Whether the step `plan` may have one more session at night. */
	hasStarts({ label, state, key }: Plan): boolean {
		const count = (name: string): number => this.#starts.get(name) ?? 0;
		return (
			count(`${label} ${state}`) < MAX_STARTS && count(key) < MAX_UNCHANGED
		);
	}

	/** Whether a step that the last one left as it was is tried again. */
	mayRepeat(plan: Plan): boolean {
		return this.night !== null && plan.kind === "agent" && this.hasStarts(plan);
	}

	/** Whether the step `plan` had all its sessions of the night. */
	isSpent(plan: Plan): boolean {
		return (
			this.night !== null && plan.kind === "agent" && !this.hasStarts(plan)
		);
	}

	/** Counts a new session for `plan`, and records the choice that its start is. */
	started(plan: Plan): void {
		const { label, state, key } = plan;
		const name = `${label} ${state}`;
		const choice = this.#starts.has(name) ? null : nightChoice(plan);
		if (choice !== null) this.#record(label, choice);
		for (const one of [name, key])
			this.#starts.set(one, (this.#starts.get(one) ?? 0) + 1);
		this.#told = plan.told ?? null;
	}

	/** Records a choice of procedure that the run itself takes. */
	#record(label: string, told: Told): void {
		const [feature = "", slice = ""] = label.split(" ");
		const { commonDir, root, facts } = readRepo(this.#run.repo.root);
		const { branch } = facts;
		const at = { feature, slice, branch, commit: headOf(root) };
		addChoice(commonDir, { kind: "procedure", ...at, ...told });
	}

	/** What the next turn of the session `id` is told: the rules while the night is on, that
	    it is over when an earlier turn had them, and what its step says; null for nothing. */
	rulesFor(id: string): string | null {
		const rules = [this.#nightFor(id), this.#told].filter(
			(text) => text !== null,
		);
		this.#told = null;
		return rules.length === 0 ? null : rules.join(" ");
	}

	#nightFor(id: string): string | null {
		const { night } = this;
		if (night !== null) return nightRules(night, this.#supposed);
		const { turns } = this.#run.log.read();
		return turns.some((turn) => turn.step.id === id && turn.isAtNight)
			? NIGHT_OVER
			: null;
	}

	/** Whether the session of `newest`, which asked, gets the rules of the night in place
	    of an answer (run-night.ts). */
	isToReply(newest: Newest): boolean {
		const { night } = this;
		return (
			night !== null && isToReply(night, this.#run.log.read().turns, newest)
		);
	}

	/** How the step of an interrupted session goes on, which its question recommends too:
	    the same session, or a new one when that is gone. Null by day, and beside files that
	    may be another window's: those are the developer's to judge. */
	wayOn({ isResumable, strange, turn }: Unfinished): "resume" | "anew" | null {
		if (this.night === null || strange.length > 0) return null;
		if (isResumable) return "resume";
		const { label, stage } = turn.step;
		this.#record(label, {
			what: `The session of ${label} ${stage} broke off, and its transcript is gone`,
			took: "a new session does the whole step",
			instead: ["leave the step for you"],
			why: "the night goes on, and uncommitted files stay as they are",
			undo: "the work of the new session",
		});
		return "anew";
	}

	/** Notes a session that ended well. */
	endedWell(): void {
		this.#broken = 0;
	}

	/** Notes a session that broke off; whether the run tries again. */
	brokeOff(): boolean {
		this.#broken += 1;
		return this.night !== null && this.#broken < MAX_BROKEN;
	}
}
