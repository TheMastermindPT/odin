// run-shift.ts: the night of one `odin run` (run.ts): what it does next while `odin night` is
// on, and how often it tried already. The rules and the limits are run-night.ts's, the
// trial slice run-trial.ts's. By day `plan` is what `odin next` says, and the rest does
// nothing.
//
// Importable: NightShift.

import { TRIAL_NOTE } from "./next-parts.ts";
import { addChoice, type Choice } from "./night-choices.ts";
import { whyNoneAbove } from "./night-rests.ts";
import { openChoiceIn, type Unread, whyUnread } from "./run-contract-read.ts";
import {
	changeAsked,
	type Looks,
	planAt,
	type Unfinished,
} from "./run-decision.ts";
import { isStoppedByHand } from "./run-interrupted.ts";
import { configOf } from "./run-limit.ts";
import type { Newest, RunLog, Step } from "./run-log.ts";
import {
	BROKEN_WAIT_MS,
	HUNG_MS,
	hungTold,
	isToReply,
	MAX_BROKEN,
	MAX_HUNG,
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
import { endedWellSince, type Outage, outageWait } from "./run-outage.ts";
import { isChangedSince, type Said, standingWord } from "./run-said.ts";
import type { Plan } from "./run-step.ts";
import {
	hasTrial,
	maxTrials,
	openTrial,
	supposeWaiting,
	trialSlice,
	trialSpot,
} from "./run-trial.ts";
import { headOf } from "./run-uncommitted.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { placeOf, placesIn } from "./trial-branch.ts";

type Run = {
	readonly repo: Repo;
	readonly log: RunLog;
	/** The feature as the call names it: `--feature <slug>`, or nothing. */
	readonly named: readonly string[];
	readonly isDry: boolean;
	readonly now: () => number;
	readonly say: (part: Pick<Step, "label" | "stage">, text: string) => void;
};

/** The proven trials that a new one stands on, and its own first step. */
type On = { readonly below: readonly string[]; readonly step: Plan };

type Told = Pick<Choice, "what" | "took" | "instead" | "why" | "undo">;

export class NightShift {
	readonly #run: Run;
	/** How many sessions each state of each slice got in this run. */
	readonly #starts = new Map<string, number>();
	/** What `odin next` said in the look at the step that goes on now: each question of it
	    starts some fifty programs. */
	readonly #looks: Looks = new Map();
	/** The names in it that the newest session counts for. */
	#newest: readonly string[] = [];
	/** The lines of #sayOnce. */
	readonly #said = new Set<string>();
	/** How many sessions in a row broke off. */
	#broken = 0;
	/** And how many of them in a row for want of a connection (run-outage.ts). */
	#outages = 0;
	/** When the last session broke off (ms); null for none. */
	#outageAt: number | null = null;
	/** How often each session was told that something it started hung. */
	readonly #hung = new Map<string, number>();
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
		const plan = planAt(repo.root, [...named, ...supposed], this.#looks);
		this.#supposed = plan.supposed;
		return plan;
	}

	/** The step of `odin next`, or at night the session that takes the place of a person,
	    until it had its share of them. */
	plan(): Plan {
		this.#looks.clear();
		if (this.night === null) return this.#planAt();
		const plan = this.#planAt("--suppose-accepted");
		const said = this.#wordOn(plan);
		return said === null
			? this.#planOn(plan)
			: this.#heed(said, this.#planAt());
	}

	/** The word of the developer on the feature of `plan` that the night does not go past. */
	#wordOn({ feature }: Plan): Said | null {
		const { repo, log } = this.#run;
		return standingWord(repo.root, log, feature);
	}

	/** What goes on after they said `said`: the work that `asked`, the step of the day,
	    names, which never goes past it; in place of the yes it waits for, the change that
	    they asked for, once, and not when it was changed since without the run. */
	#heed(said: Said, asked: Plan): Plan {
		if (asked.kind !== "person" || said.kind === "later") return asked;
		const { repo } = this.#run;
		const isDone = this.#doneSince(said);
		const change = changeAsked(repo.root, asked, said);
		if (change !== null && !isDone(change)) return change;
		const move = isDone(asked) ? nightPlan(repo.root, asked) : asked;
		return this.hasStarts(move) ? move : asked;
	}

	/** Whether the work of a step had its turn after they said `said`: in a session of the
	    run, or without it, when the slice is another one since. */
	#doneSince(said: Said): (plan: Plan) => boolean {
		const { repo, log } = this.#run;
		if (isChangedSince(repo.root, said)) return () => true;
		const since = Date.parse(said.at);
		const later = log.read().turns.filter(({ step }) => step.since > since);
		return ({ label }) => later.some(({ step }) => step.label === label);
	}

	/** Why the step `plan` does not start: the developer put its feature off. Null when they
	    did not. */
	putOff(plan: Plan): string | null {
		if (this.night === null || plan.kind === "person") return null;
		const said = this.#wordOn(plan);
		return said?.kind === "later"
			? `you said "${said.picked}" to ${said.label}, so the night does not start it`
			: null;
	}

	/** The step of the night when nothing they said holds it: `plan` supposes accepted what is
	    proven. That of the day is only looked up when it is needed. */
	#planOn(plan: Plan): Plan {
		const move = this.#trial(plan) ?? nightPlan(this.#run.repo.root, plan);
		if (move.kind !== "person" && this.hasStarts(move)) return move;
		// What the developer is asked supposes nothing.
		const asked = this.#planAt();
		if (plan.kind === "person" && asked.kind === "person") return asked;
		this.#supposed = plan.supposed;
		return plan;
	}

	/** What goes on when `plan` is the approval of the next slice's contract: what a slice
	    before it owes, a session that has the contract reviewed, or the slice as a trial
	    (run-trial.ts). Null when only the developer can go on, as with a trial that was
	    built on an old commit: nothing more is built on that. `below` names the trials that
	    this one stands on, each of them proven. */
	#trial(plan: Plan, below: readonly string[] = []): Plan | null {
		const { repo } = this.#run;
		const { root } = repo;
		const id = trialSlice(plan);
		// A product choice that they turned round comes before the work on it.
		if (id === null || plan.choices.turned.length > 0) return null;
		if (below.length >= maxTrials(repo)) return null;
		const step = this.#supposing(below, id);
		if (step.label !== `${plan.feature} ${id}`) return nightPlan(root, step);
		const trial = hasTrial(root, id);
		if (trial === "open")
			return this.#past(step, [...below, id]) ?? nightPlan(root, step);
		return trial === null && step.state === "build-owed"
			? this.#newTrial(plan, id, { below, step })
			: null;
	}

	/** The first step to a trial of the slice `id`: its contract reviewed, or its branch
	    opened. Where none can stand, no session goes over its contract either. */
	#newTrial(plan: Plan, id: string, on: On): Plan | null {
		const { repo } = this.#run;
		const spot = trialSpot(repo.root, id);
		const unread = "why" in spot ? null : whyUnread(repo, spot.place.file);
		return unread === null
			? this.#openTrial(plan, id, on)
			: this.#review(plan, unread);
	}

	/** The step that comes next when the trials `below` are supposed approved and accepted,
	    and `id` approved. Another contract that waits comes after it, and is no part of what
	    its session is told. */
	#supposing(below: readonly string[], id: string | null): Plan {
		const own = id === null ? below : [...below, id];
		const step = this.#planAt(
			"--suppose-accepted",
			...below.flatMap((one) => ["--suppose-trial", one]),
			...(id === null ? [] : supposeWaiting(this.#run.repo.root)),
		);
		const supposed = step.supposed.filter(
			(line) =>
				!line.startsWith(TRIAL_NOTE) ||
				own.some((one) => line.startsWith(`${TRIAL_NOTE}${one} `)),
		);
		this.#supposed = supposed;
		return { ...step, supposed };
	}

	/** What goes on past the newest of the proven trials `stack`, where the night stood at
	    `step`: the design of the next slice, or that one as a trial on it. Null when it goes
	    no further: something is owed there, `night.max_trials` is reached, or a product
	    choice is open that the next slice would be built on. */
	#past(step: Plan, stack: readonly string[]): Plan | null {
		const { repo } = this.#run;
		const id = stack.at(-1) ?? "";
		if (step.state !== "accept-owed" || stack.length >= maxTrials(repo))
			return null;
		const why = this.#openChoice(id);
		if (why !== null) {
			const part = { label: step.label, stage: "trial" };
			this.#sayOnce(part, `no slice is built on it: ${why}`);
			return null;
		}
		return this.#onTop(this.#supposing(stack, null), stack);
	}

	/** What the night does with `next`, the step past the proven trials `stack`: only the
	    design of one more slice, and that slice as a trial. */
	#onTop(next: Plan, stack: readonly string[]): Plan | null {
		if (next.state === "slice-owed" && next.kind === "agent") return next;
		if (next.state === "draft")
			return reviewContract(this.#run.repo.root, next);
		const move = this.#trial(next, stack);
		return move?.kind === "person" ? null : move;
	}

	/** Which product choice of the trial `id`, one that a slice above would have to be done
	    again for, is open: by what its readers reported, or by what the night took for the
	    developer. The stricter of the two counts; null when neither names one. */
	#openChoice(id: string): string | null {
		const { repo } = this.#run;
		const place = placeOf(repo.root, id);
		if (place === null) return `odin status reads no slice ${id} here`;
		const { slug: feature, file } = place;
		const known = placesIn(repo.root).map(({ slice }) => slice.id);
		const taken = { feature, slice: id, known };
		return whyNoneAbove(repo.commonDir, taken) ?? openChoiceIn(repo, file);
	}

	/** The session that has the contract of `plan` reviewed, which `unread` says it is not;
	    null, with the reason said, once it had its share. One that brought no report on this
	    text is not followed by a second one. */
	#review(plan: Plan, { why, isUnnamed }: Unread): Plan | null {
		const review = reviewContract(this.#run.repo.root, plan);
		if (review === null) return null;
		const isVain =
			isUnnamed && this.#countOf(`${review.label} ${review.state}`) > 0;
		if (!isVain && this.hasStarts(review)) return review;
		this.#sayOnce({ label: review.label, stage: "trial" }, `not built: ${why}`);
		return null;
	}

	/** Says a line that each look at the step would say again. */
	#sayOnce(part: Pick<Step, "label" | "stage">, text: string): void {
		const line = `${part.label}: ${text}`;
		if (this.#said.has(line)) return;
		this.#said.add(line);
		this.#run.say(part, text);
	}

	/** How many sessions of this run had the state or the step `name` (`started`). */
	#countOf(name: string): number {
		return this.#starts.get(name) ?? 0;
	}

	/** Opens the trial of the slice `id` on the trials `below`, and gives its first step; a
	    dry run gives `step`, what that would be. */
	#openTrial(plan: Plan, id: string, { below, step }: On): Plan | null {
		const { repo, say, isDry } = this.#run;
		const part = { label: `${plan.feature} ${id}`, stage: "trial" };
		const opened = (isDry ? trialSpot : openTrial)(repo.root, id);
		if ("why" in opened) {
			this.#sayOnce(part, `cannot be built as a trial: ${opened.why}`);
			return null;
		}
		if (isDry) return step;
		this.#looks.clear();
		say(part, `its contract is not approved: built on ${opened.branch}`);
		return this.#trial(plan, below);
	}

	/** Whether the step `plan` may have one more session at night. */
	hasStarts({ label, state, key }: Plan): boolean {
		return (
			this.#countOf(`${label} ${state}`) < MAX_STARTS &&
			this.#countOf(key) < MAX_UNCHANGED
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
		this.#newest = [name, key];
		this.#count(1);
		this.#told = plan.told ?? null;
	}

	#count(by: number): void {
		for (const one of this.#newest)
			this.#starts.set(one, this.#countOf(one) + by);
	}

	/** Records a choice of procedure that the run itself takes. */
	#record(label: string, told: Told): void {
		const [feature = "", slice = ""] = label.split(" ");
		const { commonDir, root, facts } = readRepo(this.#run.repo.root);
		const { branch } = facts;
		// Which step comes next changes nothing in a slice, so none above rests on it.
		const at = {
			...{ feature, slice, branch, commit: headOf(root) },
			rests_above: false,
		};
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
		if (night !== null) {
			const { command_minutes } = configOf(this.#run.repo).night;
			return nightRules(night, this.#supposed, command_minutes);
		}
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
	    the same session, or a new one when that is gone. Null by day, beside files that may
	    be another window's, and for a step that the developer put off or a session that they
	    may have stopped themselves: those are theirs to judge. */
	wayOn(plan: Plan, found: Unfinished): "resume" | "anew" | null {
		const { isResumable, strange, turn } = found;
		if (this.night === null || strange.length > 0) return null;
		if (this.putOff(plan) !== null || isStoppedByHand(turn)) return null;
		if (isResumable) return "resume";
		if (this.#run.isDry) return "anew";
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
		this.#outages = 0;
		this.#outageAt = null;
	}

	/** Whether it is an outage: one that only words tell is none once another session of the
	    repository ended well since the last such end. */
	#isOutage(outage: Outage): boolean {
		const { repo, log, now } = this.#run;
		const since = this.#outageAt;
		this.#outageAt = now();
		if (outage !== "words" || since === null) return outage !== null;
		return !endedWellSince(repo.commonDir, log.root, since);
	}

	/** Notes a session that broke off, for want of a connection as `outage` says: how long
	    the run waits before it tries again (ms), or null when it does not. An outage is
	    waited out as long as the night is on. */
	brokeOff(outage: Outage): number | null {
		if (this.night === null) return null;
		if (this.#isOutage(outage)) {
			this.#outages += 1;
			// A start that an outage took is no try of its step.
			this.#count(-1);
			this.#newest = [];
			return outageWait(this.#outages);
		}
		this.#broken += 1;
		return this.#broken < MAX_BROKEN ? BROKEN_WAIT_MS : null;
	}

	/** How long something that a session started may run after its turn, with nothing new
	    from it (ms): as long as it likes by day. */
	get hungAfter(): number {
		return this.night === null ? Number.POSITIVE_INFINITY : HUNG_MS;
	}

	/** What the session `id` is told when `hung`, the last thing it did, left something
	    running that was ended; null for nothing, and once it was told so MAX_HUNG times. */
	hungText(id: string, hung: string | null): string | null {
		if (hung === null || this.night === null) return null;
		const before = this.#hung.get(id) ?? 0;
		if (before >= MAX_HUNG) return null;
		this.#hung.set(id, before + 1);
		return hungTold(hung);
	}
}
