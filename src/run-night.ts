// run-night.ts: what `odin run` (run.ts) does otherwise while `odin night` is on, when
// nobody is there to answer. By day nothing of this file is used but nightNow.
//   rules    every turn of a session is told who decides what (nightRules): the session
//            takes its own recommended fix of a finding and the recommended way on, and a
//            product choice only when it can be undone inside the slice. It never approves
//            and never accepts;
//   reply    a session that asks all the same is told once more, by the program
//            (NIGHT_REPLY). That is no answer: nothing is kept as a human one. A question
//            that the session puts aside (`"aside": true` beside its questions), asks again
//            word for word, or asks after MAX_REPLIES others stays open for the developer,
//            and stops this feature;
//   moves    a person's step of `odin next` that is only procedure, or a failed proof,
//            goes to a session (nightPlan). An approval and an acceptance never do.
// How often a thing is tried is limited (MAX_*): a night must not go round in circles.
//
// An acceptance is not needed for the next step: the run asks `odin next` to suppose it for
// a slice that is proven, with clear reviews (`--suppose-accepted`), and records what it
// starts for that reason as a choice of the night (nightChoice).
//
// Work that hangs is ended (run-watch.ts), and its session told so (hungTold).
//
// Importable: nightNow, nightRules, nightChoice, NIGHT_OVER, NIGHT_REPLY, hungTold, asideIn,
// isToReply, nightPlan, reviewContract, Night, MAX_STARTS, MAX_UNCHANGED, MAX_BROKEN,
// BROKEN_WAIT_MS, HUNG_MS, MAX_HUNG, NIGHT_STEPS.

import { basename, resolve } from "node:path";
import { nightAround } from "../skills/_shared/night.mjs";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { TRIAL_NOTE } from "./next-parts.ts";
import type { Choice } from "./night-choices.ts";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { AbsPath } from "./packet-types.ts";
import type { Newest } from "./run-log.ts";
import { listOf } from "./run-question.ts";
import type { Plan } from "./run-step.ts";
import { readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";

/** How many questions of one session get the rules in one night. */
const MAX_REPLIES = 8;
/** How many sessions one state of one slice gets in one run. */
export const MAX_STARTS = 3;
/** And how many when the one before changed nothing on record. */
export const MAX_UNCHANGED = 2;
/** How many sessions in a row may break off, and the wait before the next try. */
export const MAX_BROKEN = 4;
export const BROKEN_WAIT_MS = 10 * 60_000;
/** How long something may run on after the turn that started it, with nothing new from
    it, and how often one session is told that it hung. */
const HUNG_MIN = 30;
export const HUNG_MS = HUNG_MIN * 60_000;
export const MAX_HUNG = 2;
/** The most steps of a run at night, when `--max-steps` does not say. */
export const NIGHT_STEPS = 500;

export type Night = {
	readonly from: Date;
	readonly until: Date;
	/** Whether the developer let sessions send to a second model. */
	readonly cross: boolean;
};

/** The night that is on at `now` for the repository, or null. */
export const nightNow = (commonDir: string, now: number): Night | null => {
	const { on, from, until, cross } = nightAround(commonDir, now);
	return on && from !== null && until !== null ? { from, until, cross } : null;
};

const CROSS = {
	yes: "The developer allowed sending to a second model tonight: where a skill asks before such a send, the answer is yes.",
	no: "Sending to a second model is not allowed tonight: go on without it, and record that review as unavailable.",
};

/** What a session is told while the night is on, with what the run supposes of the slices
    before its own (`supposed`), and how long an `odin queue` may run (queue-limit.ts). */
export const nightRules = (
	{ until, cross }: Night,
	supposed: readonly string[] = [],
	commandMinutes = 120,
): string =>
	[
		`The night is on until ${clockOf(until)}: the developer sleeps, and nobody can answer. In this session these rules stand in place of every line of a skill that says to ask the developer, or that only they decide.`,
		"(1) A finding of a review, a failed check, a cap on review rounds: take the fix you recommend and go on. The reviewer who raised a finding, or a new one of the same role, reads the fix: after a fix run every reviewer of the lane again on the new contract or candidate packet, until each one reports no blocker on it; the delta pass of one reviewer is not enough at night. Two tries for one problem, then one with another mechanism, from odin:mechanism-scout, that keeps every approved behavior; then put the work aside.",
		"(2) Procedure, such as which slice comes next, a prep refactor or a small point: take the option you recommend.",
		"(3) A product choice, which is anything a user gets or sees that the contract does not settle: what the intent, an approved contract or the product of today answers is none, so follow that. Else take the option you recommend, but only when it can be undone inside this slice and you can say what that costs; else put the work aside. Never change an approved contract, and of an approved intent.md only its Developer Context and later_slices: a new decision goes into the slice file.",
		"(4) A contract you write: ground it on the code as it is now, settle its product choices by rule 3, write what you took into it and record it, review it as by day, record what you take for each open-choice line of a reviewer too, small ones as well, set its status to in-review, and end your turn. Whatever its size, give the reviewers the intent packet as a file (odin packet --mode intent ... --out <file>) with its packet_sha256, and change nothing in the slice after they read it, or have it read again: only a contract whose very text they all read is built tonight. Do not ask for its approval or its build, and never run odin approve record.",
		"(5) When the proofs of a slice are complete and its reviews are clear, end your turn. Do not ask whether it is accepted, and never run odin accept without --check.",
		"(6) Local commits of this step on the branch that is checked out are allowed: one for each slice, amended while its own reviews go on; a fix of a deep review is a commit of its own and amends none. Never commit with --quiet: git's own line tells odin run that a commit is yours and not the developer's. Nothing may leave the computer: no push, no pull request, no message.",
		CROSS[cross ? "yes" : "no"],
		'(7) Record each choice of rules 1 to 3 when you take it: odin night took --slice <id> --kind <product|finding|procedure> --what "<what was to decide>" --took "<what you took>" --instead "<another option>" --why "<why>" --undo "<what undoing it costs>" --rests-above <yes|no>. That is yes when a slice built on this one would have to be done again if the choice were turned round (a shape of stored data, a name or rule that other slices use, a promise across screens), and no for a small one (the order of ties, an empty value, a wording); with yes, or left out, no slice is built on this one tonight. Each text has at most 300 characters, in the language that you speak to the developer, in plain words of what they get, not of the code. The developer reads them before they say yes.',
		"(8) No proof, review or test is left out or shortened because it is night, and a check that is broken never counts as passed.",
		`(9) A command that odin queue runs is ended after ${commandMinutes} minutes, without a result; its wait in the line does not count. Split a run that needs longer, such as a mutation run, into parts, or give it --time-limit <minutes>.`,
		'To put work aside, end your turn with the question for the developer, with what was tried and learned in it, and "aside":true beside its questions: ODIN-QUESTION {"aside":true,"questions":[...]}. Do this only when the rules leave the decision to them.',
		...supposed.map(
			(what) =>
				`For this step: ${what}. That is no yes of theirs. Where a command cannot work out its base for that reason, give it with --base.`,
		),
	].join(" ");

type Told = Pick<Choice, "what" | "took" | "instead" | "why" | "undo">;

/** The choice of procedure that the run takes at night by starting `plan`, for the
    developer to read; null when it takes none. */
export const nightChoice = ({ state, label, supposed }: Plan): Told | null => {
	if (supposed.length === 0) return null;
	const why = "its proofs are complete and its reviews are clear";
	if (state === "deep-review-owed")
		return {
			what: "The plan names no other slice, and not every slice is accepted",
			took: "the review of the whole feature",
			instead: ["another slice", "wait for you"],
			why,
			undo: "nothing but that review, and the commits of its fixes",
		};
	if (state !== "build-owed") return null;
	// A trial says itself what it is, in every question about it (night-notes.ts).
	if (supposed.some((line) => line.startsWith(TRIAL_NOTE))) return null;
	return {
		what: `${label} comes after a slice that you have not accepted`,
		took: "build it on that slice",
		instead: ["wait for you"],
		why,
		undo: `the commit of ${label}`,
	};
};

/** What a session is told by day that worked at night: the rules it was given stay in what
    it read. */
export const NIGHT_OVER =
	"The night is over: the rules of the night that you were given count no more. The developer decides again, so ask as you were told before them.";

/** What a session gets that asked at night. The rules follow it (run-host.ts). */
export const NIGHT_REPLY =
	"Nobody answered your question, since the night is on. Settle it by the rules of the night below, record what you take, and go on with your step. When the rules leave it to the developer, put the work aside as they say.";

/** What a session is told when what it left running was ended; `last` is the last thing it
    did. */
export const hungTold = (last: string): string =>
	`Something you started still ran long after your turn was over, and it hung: no sign of it for ${HUNG_MIN} minutes, or no end for hours. So odin run ended it, with all that it had started. An odin queue is never ended so. The last thing you did: ${last}. What it was to show is not shown: do not take it for passed. See what your step still needs, start nothing in the background without a time limit (odin queue takes --time-limit <minutes>), and finish the step.`;

/** The questions `asked` as they are kept, and whether the session put them aside. */
export const asideIn = (
	asked: string,
): { readonly asked: string; readonly isAside: boolean } => {
	const questions = listOf(asked);
	if (questions === null) return { asked, isAside: false };
	const { aside } = Object(JSON.parse(asked)) as { readonly aside?: unknown };
	return aside === undefined
		? { asked, isAside: false }
		: { asked: JSON.stringify({ questions }), isAside: aside === true };
};

/** Whether the open question of `newest`, the last of `turns`, gets the rules of `night`. */
export const isToReply = (
	{ from }: Night,
	turns: readonly Newest[],
	newest: Newest,
): boolean => {
	if (newest.isAside) return false;
	const before = turns.filter(
		(turn) =>
			turn.step.id === newest.step.id &&
			turn.step.turn !== newest.step.turn &&
			turn.asked !== null &&
			turn.step.since >= from.getTime(),
	);
	return (
		before.length < MAX_REPLIES &&
		!before.some(({ asked }) => asked === newest.asked)
	);
};

/** The skill call that settles a person's step at night, and what its session is told of it
    besides. */
type Call = { readonly next: string; readonly told?: string };

/** `file`, from the home of `.odin/`, as a skill call names it. */
const pathIn = (root: AbsPath, file: string): string =>
	resolve(homeOf(readRepo(root)).root, file).replaceAll("\\", "/");

const onFeature = (root: AbsPath, { feature }: Plan): string =>
	`/odin:implement ${pathIn(root, `.odin/artifacts/features/${feature}/intent.md`)}`;

const onSlice = (_: AbsPath, { slice_file: file }: Plan): Call | null =>
	file === null ? null : { next: `/odin:implement ${file}` };

/** The deep review after its one fix round: read once more when no review names the fixes,
    fixed once more when it found blockers again. */
const onReview = (root: AbsPath, plan: Plan): Call => {
	const [blocked] = plan.evidence.filter((line) => line.endsWith(" blocked"));
	const file = blocked?.replace(/: merge_status blocked$/, "");
	return file === undefined
		? {
				next: "/odin:deep-review",
				told: "The fix round of the deep review ran, and no review read the fixes. The rules of the night allow one more deep review: make it.",
			}
		: {
				next: `/odin:implement ${pathIn(root, file)}`,
				told: "The deep review found blockers again after its fix round. The rules of the night allow one more fix round: make it, with another mechanism where the last fix did not hold.",
			};
};

/** The person's steps that are work at night, each with what a session does there. Any
    other one is the developer's. */
const CALLS: {
	readonly [state: string]: (root: AbsPath, plan: Plan) => Call | null;
} = {
	"review-or-accept": onSlice,
	"proof-failed": onSlice,
	"review-cap": onReview,
	"validation-failed": (root, plan) => ({
		next: onFeature(root, plan),
		told: `The validation of the feature failed: ${personText(plan)}. Read that report, repair what it names, each repair proven as any other, and commit it on top as a fix of the review it belongs to. Do not write a report yourself: the validation runs again after this step. Change no approved contract, and put aside what only the developer can settle.`,
	}),
	"suite-failed": (root, plan) => ({
		next: onFeature(root, plan),
		told: `The full suite is red after a merge that was solved by hand: ${personText(plan)}. Find which of these it is. A slice's code was lost in the merge: repair it in a commit on top. The computer or the environment was the reason: run the suite again as that text names it. The test is red on the target branch too: that is the developer's, so put it aside.`,
	}),
};

const personText = (plan: Plan): string =>
	plan.kind === "person" ? plan.decision : plan.state;

/** `plan`, or the session that takes its place at night (see the header). */
export const nightPlan = (root: AbsPath, plan: Plan): Plan => {
	if (plan.kind !== "person" || plan.feature === null) return plan;
	if (plan.state === "draft") return reviewContract(root, plan) ?? plan;
	const call = Object.hasOwn(CALLS, plan.state)
		? (CALLS[plan.state]?.(root, plan) ?? null)
		: null;
	if (call === null) return plan;
	const { kind: _, decision: __, ...rest } = plan;
	const stage = call.next.startsWith("/odin:deep-review")
		? "deep-review"
		: "implement";
	return { ...rest, kind: "agent", stage, ...call };
};

/** The session that finishes the contract that `plan` waits for, its review included;
    null when that is no slice file. */
export const reviewContract = (root: AbsPath, plan: Plan): Plan | null => {
	const [file = ""] = plan.toApprove ?? [];
	const id = SLICE_FILE_NAME.exec(basename(file))?.[2];
	if (plan.kind !== "person" || id === undefined) return null;
	const { root: home } = homeOf(readRepo(root));
	const next = `/odin:design ${resolve(home, file).replaceAll("\\", "/")}`;
	const { kind: _, decision: __, ...rest } = plan;
	const label = `${plan.feature} ${id}`;
	return { ...rest, kind: "agent", stage: "design", label, next };
};
