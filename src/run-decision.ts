// run-decision.ts: the decisions of `odin run` that no session asked, such as whether the
// developer accepts a slice. No list of them is stored: `odin next` gives them again for
// as long as they are owed, so a closed window loses none. One is
//   named      by an id, `3f9a1c2e.d`, made of the worktree, the step, its commit, the
//              contracts or commits that a yes would cover (run-asked.ts) and the notes
//              below, so it stays the same until one of them changes;
//   asked      as an input of AskUserQuestion whose header is the id, and whose options
//              begin with their number: "1. Accept". A window may put the question and the
//              descriptions in the developer's language, never the labels. The question of
//              an acceptance ends with what the proofs cannot settle (`decision_notes` of
//              `odin next`), for the developer to judge;
//   answered   in the window, whose cycle hook keeps the answer with that header, whatever
//              the language or the words of the question (hooks/record-cycle-event.mjs);
//   kept       by keepDecision: the answer moves from the window's checkout to the worktree
//              that it is about, with `decision`, which says what it may prove
//              (skills/_shared/approval.mjs judgeAnswers). What it may prove comes from the
//              label that the hook saw, when it is Odin's own word for word, and from
//              nothing else: the words that the window gives with --answer prove nothing.
//              Any other label proves nothing, and is kept as it was. An answer the hook did not see
//              is refused: what a program says of the developer is no proof.
// Doing what was decided is not done here: `odin run` never accepts or approves. It
// carries out two decisions itself. One is how a step goes on whose session was interrupted
// (run-interrupted.ts): `odin next` does not know of it, so its id is made of the session,
// its turn and the tries to resume it, so that a try that failed asks again. Only Odin's
// own label is a choice (wayOf). Like any kept answer it carries the kept one before it when
// that is about something else (carriedBy), so an approval or a no outlives it.
// The other is whether a new session goes over uncommitted files that `odin run` has no
// record of leaving (run-uncommitted.ts). Its id is made of the step, the commit, the
// newest turn and the paths of those files. So an answer counts for those files only:
// another file there, which may be another window at work, another commit or another step
// asks again, and saving one of them again does not. When a session was interrupted too,
// the one question about it names those files and its id is made of them as well: a
// worktree keeps one answer, so two questions in a row would undo each other.
//
// A product choice that a night took is a decision too, asked before the yes that it is
// about (dueDecision). Its answer is kept with the choice (night-notes.ts ruleChoice): the
// choice stays, or `odin run` gives the change to a session (turnedRound).
//
// Importable: planAt, planIn, changeAsked, decisionOf, askNow, unfinishedIn, strangeWorkIn, strangeText, wayOf, isToFinish, isRuling, isCarriedOut, INTERRUPTED, NIGHT_CHOICE, UNCOMMITTED, Unfinished, StrangeWork, idleAt, keepDecision, Decision, Idle.

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
	ANSWER_WINDOW_MS,
	isFreshHere,
	type KeptDecision,
	type LastAnswer,
} from "../skills/_shared/approval.mjs";
import { CHOICES as ASKED } from "../skills/_shared/bound-question.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { isDecisionId } from "../skills/_shared/decision-id.mjs";
import {
	INTERRUPTED_LABELS,
	interruptedOptions,
	numbered,
	UNCOMMITTED_LABELS,
} from "../skills/_shared/interrupted-choice.mjs";
import { chainOf, withKept } from "../skills/_shared/kept-answer.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { toEnvelope } from "./contract.ts";
import { nextCommand, nextResult } from "./next.ts";
import type { Choice as NightChoice } from "./night-choices.ts";
import {
	changedSince,
	choiceAt,
	fileOfChoice,
	ruleChoice,
} from "./night-notes.ts";
import type { AbsPath } from "./packet-types.ts";
import { lateText, putAnswer, readAnswerOf, takeAnswer } from "./run-answer.ts";
import {
	askedAbout,
	coversText,
	rememberAsked,
	type Scope,
	scopeNow,
} from "./run-asked.ts";
import { isFollowed, logAt, pathsOf } from "./run-fleet.ts";
import { openSessions } from "./run-host.ts";
import { type Interruption, interruptionOf } from "./run-interrupted.ts";
import { RunLog } from "./run-log.ts";
import { morningQuestion } from "./run-morning.ts";
import { reviewContract } from "./run-night.ts";
import { dropIdPanels, isOwnPanel } from "./run-panels.ts";
import { gitDirOf } from "./run-place.ts";
import {
	besideNote,
	changeText,
	keepSaid,
	type Said,
	wordsIn,
} from "./run-said.ts";
import {
	type Plan,
	planOf,
	QUESTION_OPEN,
	Stopped,
	WhichFeature,
} from "./run-step.ts";
import { worktreeFlag } from "./run-target.ts";
import { supposeWaiting, trialIn } from "./run-trial.ts";
import { dropTrial } from "./run-trial-end.ts";
import { atStart, headOf } from "./run-uncommitted.ts";
import { isTrial } from "./status-artifacts.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { placesIn } from "./trial-branch.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** An option of the question, and what picking it proves. */
type Choice = {
	readonly label: string;
	readonly description: string;
	readonly grants: KeptDecision["grants"];
	/** Of a product choice of the night: what the developer wants instead, null to keep it. */
	readonly to?: string | null;
};

export type Decision = {
	readonly id: string;
	readonly label: string;
	readonly state: string;
	readonly feature: string | null;
	/** The slice file it is about (a real path); null for the whole feature. */
	readonly file: string | null;
	readonly choices: readonly Choice[];
	/** The number of the product choice of the night that it is about. */
	readonly night?: number;
	/** The slice whose trial it is about (run-trial.ts). */
	readonly trial?: string;
	/** What a yes proves; null or absent when no choice proves anything. */
	readonly asks?: KeptDecision["grants"];
	/** What such a yes is about (run-asked.ts). */
	readonly scope?: Scope;
	/** The input of AskUserQuestion as JSON. */
	readonly asked: string;
};

/** What a worktree owes in which nothing runs. */
export type Idle = {
	readonly label: string;
	readonly state: string;
	/** The decision it waits for; null when `odin run` can go on there, or for `elsewhere`. */
	readonly decision: Decision | null;
	/** What to do about a question that another window asked there and nothing shows to
	    have ended; null for none. */
	readonly elsewhere: string | null;
	/** About when the last run there ended (ms). */
	readonly since: number;
	/** The answer it has already, to a decision that is still owed; else null. One that is
	    no choice how a step goes on, when that is asked, is none. */
	readonly answered: string | null;
};

/** What `odin next ...args` says in the worktree at `root`, checked (run-step.ts). A panel
    of `odin run` itself that is still open, or was when its window closed, hides nothing
    (run-panels.ts). `looks` holds what it said already, for a caller that asks several
    things of one moment. */
export const planAt = (
	root: AbsPath,
	args: readonly string[],
	looks: Looks = new Map(),
): Plan => {
	const step = (words: readonly string[]): Plan => {
		const key = JSON.stringify(words);
		const plan = looks.get(key) ?? stepAt(root, words);
		looks.set(key, plan);
		return plan;
	};
	const plan = step(args);
	const trial = trialIn(root, plan);
	if (trial === null) return turnedRound(root, plan);
	// What the slices before the trial owe comes before its contract: it stands on them.
	const first = step([...args, ...supposeWaiting(root)]);
	const isBefore = first.label !== `${first.feature} ${trial}`;
	return turnedRound(root, isBefore ? first : plan);
};

/** What `odin next` said, by its arguments (planAt). */
export type Looks = Map<string, Plan>;

/** `plan`, or the session that makes the change when the developer turned a product choice
    of the night round and nothing changed since (night-notes.ts). */
const turnedRound = (root: AbsPath, plan: Plan): Plan => {
	const [n] = plan.choices.turned;
	if (n === undefined || plan.choices.open.length > 0) return plan;
	const choice = choiceAt(readRepo(root).commonDir, n);
	const { what, took, ruling } = choice;
	const work = plan.toApprove
		? reviewContract(root, plan)
		: withImplement(plan, plan.slice_file ?? fileOfChoice(root, choice));
	if (work === null || ruling?.ruled !== "turn") return plan;
	return {
		...work,
		told: `The developer turned round the product choice #${n} that the night took for them. It was: ${what} Taken: ${took}. They want this instead: ${ruling.to}. Make that change in this step, with its tests. When a contract that they approved must change for it, ask them.`,
	};
};

/** The session that makes the change which the developer asked for in place of the yes that
    `plan` waits for (run-said.ts); null when they did not say what to change. */
export const changeAsked = (
	root: AbsPath,
	plan: Plan,
	said: Said,
): Plan | null => {
	const told = changeText(said);
	if (told === null || plan.kind !== "person") return null;
	const [file = plan.slice_file] = said.files;
	const work =
		said.asks === "approve"
			? reviewContract(root, plan)
			: withImplement(plan, file);
	return work === null ? null : { ...work, told };
};

/** The session that works on the slice `file` in place of a person's step `plan`. */
const withImplement = (plan: Plan, file: string | null): Plan | null => {
	if (plan.kind !== "person" || file === null) return null;
	const { kind: _, decision: __, ...rest } = plan;
	const next = `/odin:implement ${file}`;
	return { ...rest, kind: "agent", stage: "implement", next };
};

const stepAt = (root: AbsPath, args: readonly string[]): Plan =>
	planOf(toEnvelope(nextCommand, nextResult(args, root, isOwnPanel)));

const choice = (
	label: string,
	description: string,
	grants: Choice["grants"] = null,
): Choice => ({ label, description, grants });

const ACCEPT = choice(...ASKED.accept, "accept");
const CHANGES = choice(...ASKED.changes);
const APPROVE = choice(...ASKED.approve, "approve");
/** Beside those two, when the slice was built as a trial already (run-trial.ts). */
const DROP = choice(
	"Drop the trial",
	"The work that the night built on this contract is deleted; the contract stays unapproved",
);
const ANOTHER = choice(
	"Another slice",
	"Plan more work for this feature first",
);

/** The options for the states whose decision is known; `decision` tells the two forms of
    the states that may hold an acceptance. */
const CHOICES: {
	readonly [state: string]: (decision: string) => readonly Choice[];
} = {
	"accept-again": () => [ACCEPT, CHANGES],
	"accept-before-validate": () => [ACCEPT, CHANGES],
	"accept-owed": () => [ACCEPT, CHANGES],
	"review-or-accept": () => [
		ACCEPT,
		choice(
			"Review it first",
			"Run the review of this result before you decide",
		),
		CHANGES,
	],
	"continue-or-accept": () => [
		ACCEPT,
		choice("Continue", "Build the next slice, and accept both later"),
		CHANGES,
	],
	"more-or-finish": (decision) =>
		/\baccepts\b/.test(decision)
			? [ACCEPT, ANOTHER, CHANGES]
			: [ANOTHER, choice("Finish", "Review the whole feature and close it")],
	"review-cap": (decision) => [
		choice("Review once more", "Read the last fixes before going on"),
		/\baccept\b/.test(decision)
			? choice("Accept and go on", "Without a review of the fixes", "accept")
			: choice("Go on", "Without a review of the last fixes"),
	],
	approve: () => [APPROVE, CHANGES],
	draft: () => [APPROVE, CHANGES],
	"re-approve": () => [APPROVE, CHANGES],
};

const NOT_NOW = choice(INTERRUPTED_LABELS.notNow, "Leave it as it is");
const OTHER_CHOICES = [choice("Go on", "Do what it says"), NOT_NOW];

/** The state of the decision how an interrupted step goes on. */
export const INTERRUPTED = "interrupted";
const RESUME = choice(
	INTERRUPTED_LABELS.resume,
	"The same session goes on where it stopped, with all it knows",
);
const ANEW = choice(
	INTERRUPTED_LABELS.anew,
	"A new session does the whole step; uncommitted files stay as they are",
);

const WAYS = { resume: RESUME, anew: ANEW, notNow: NOT_NOW };

/** The state of the decision whether a new session goes over uncommitted work. */
export const UNCOMMITTED = "uncommitted";
const GO_ON = choice(
	UNCOMMITTED_LABELS.goOn,
	"A new session does the step with these files as they are: only when no other window works there",
);
const FINISH = choice(
	UNCOMMITTED_LABELS.finish,
	"Nothing starts and nothing is changed; finish and commit the work where it was begun",
);

/** Whether `odin run` itself carries out the decision of `state`. */
export const isCarriedOut = (state: string): boolean =>
	state === INTERRUPTED || state === UNCOMMITTED;

/** States that are no decision with an id: a question asked in another window, which is
    answered there (Idle `elsewhere`), and a worktree with no work in progress. */
const NOT_OURS = new Set([QUESTION_OPEN, "start"]);

/** Whether the question of `plan` is whether its result is accepted. */
const isResultAsked = ({ state }: Plan, choices: readonly Choice[]): boolean =>
	Object.hasOwn(CHOICES, state) && choices.includes(ACCEPT);

const questionOf = (
	plan: Plan,
	decision: string,
	choices: readonly Choice[],
): string =>
	isResultAsked(plan, choices)
		? `${plan.label}: do you accept the result? (${decision})`
		: `${plan.label}: ${decision}`;

/** The number at the start of `label` ("2. ..."), or null. */
const numberOf = (label: string): number | null => {
	const found = /^\s*(\d+)\s*[.)]/.exec(label);
	return found === null ? null : Number(found[1]);
};

/** The state of the decision about a product choice that the night took. */
export const NIGHT_CHOICE = "night-choice";

const LABEL_MAX = 40;
const cut = (text: string): string =>
	text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text;

/** The labels of the ways on from a product choice: keep it, or each other option. */
const waysOf = ({ took, instead, undo }: NightChoice): readonly Choice[] => {
	const others = instead.slice(0, 3);
	return [
		{ ...choice("Keep it", `It stays: ${took}`), to: null },
		...others.map((to) => ({
			...choice(
				others.length === 1 ? "Turn it round" : `Turn it round (${cut(to)})`,
				`A session changes it to: ${to}. That costs: ${undo}`,
			),
			to,
		})),
	];
};

/** What turning a choice of the slice `id` round does to the trials that stand on it. */
const builtAbove = (root: AbsPath, id: string): string => {
	const at = placesIn(root);
	const below = at.findIndex(({ slice }) => slice.id === id);
	if (below === -1) return "";
	const above = at.slice(below + 1).filter(({ slice }) => isTrial(slice));
	if (above.length === 0) return "";
	const names = above.map(({ slice }) => slice.id).join(" and ");
	return ` The night built ${names} on ${id}: when you turn this round, ${above.length === 1 ? "it is" : "they are"} put on the changed ${id} and ${above.length === 1 ? "owes its" : "owe their"} proofs again.`;
};

/** The decision about the first product choice of the night that comes before the yes
    `plan` asks for, or null for none. */
const choiceDecision = (root: AbsPath, plan: Plan): Decision | null => {
	const [n] = plan.choices.open;
	if (plan.kind !== "person" || n === undefined) return null;
	const { label, feature } = plan;
	const found = choiceAt(readRepo(root).commonDir, n);
	const { what, took, why, slice, ruling } = found;
	const lead = `${feature} ${slice}: in the night, without you, this product choice was taken (#${n}): ${what} Taken: ${took}.`;
	const isTurned = ruling?.ruled === "turn";
	const choices = isTurned ? settledWays(ruling.to) : waysOf(found);
	const text = isTurned
		? `${lead} You asked for: ${ruling.to}. This changed since: ${changedSince(root, found)}. Is that what you wanted?`
		: `${lead} Why: ${why}.${builtAbove(root, slice)} Do you keep it?`;
	return {
		...{ label, state: NIGHT_CHOICE, feature, file: null, choices, night: n },
		...asked(text, choices, [
			...[cycleShardId(root), NIGHT_CHOICE, n, found.at],
			...(isTurned ? [text] : []),
		]),
	};
};

/** The ways on from a choice that they turned round to `to`, once something changed. */
const settledWays = (to: string): readonly Choice[] => [
	{ ...choice("Yes, it is right", "The choice is settled"), to: null },
	{ ...choice("Not yet", `A session works on it again: ${to}`), to },
];

/** What the developer is asked for `plan`: the product choices of the night first. */
const dueDecision = (root: AbsPath, plan: Plan): Decision | null =>
	choiceDecision(root, plan) ?? decisionOf(root, plan);

/** `question` between what the slice does and what the developer must see before a yes. */
const withTold = (
	question: string,
	{ lead, decisionNotes }: Pick<Plan, "lead" | "decisionNotes">,
): string => {
	// What follows the question is a sentence of its own.
	const isOpen = decisionNotes.length > 0 && !/[.?!]$/.test(question);
	const whole = `${question}${isOpen ? "." : ""}`;
	const told = [whole, ...decisionNotes].join(" ");
	return lead === null ? told : `${lead}\n${told}`;
};

/** The question for `plan` itself: after a night the short one (run-morning.ts), which has a
    list, so that what a yes covers stands on a line of its own. */
const wordsOf = (
	plan: Plan,
	{
		decision,
		choices,
		scope,
	}: Pick<Decision, "choices"> & {
		readonly decision: string;
		readonly scope: Scope;
	},
): string => {
	const { label, state, lead } = plan;
	const { contracts } = scope;
	const isResult = isResultAsked(plan, choices);
	const morning =
		lead === null
			? null
			: morningQuestion({ label, state, decision, isResult, contracts });
	const covers = coversText(scope);
	if (morning === null)
		return `${questionOf(plan, decision, choices)}${covers}`;
	return covers === "" ? morning : `${morning}\n${covers.replace(/^\. /, "")}`;
};

/** What the developer is told of commits beside the change that they asked for in the slice
    `file` (run-said.ts); empty for nothing. */
const besideIn = (root: AbsPath, file: string | null): readonly string[] => {
	if (file === null) return [];
	const { root: folder } = new RunLog(readRepo(root));
	const note = besideNote({ folder, root }, file);
	return note === null ? [] : [note];
};

/** The decision that `plan` asks for in the worktree at `root`, or null for none. */
export const decisionOf = (root: AbsPath, plan: Plan): Decision | null => {
	if (plan.kind !== "person" || NOT_OURS.has(plan.state)) return null;
	const { state, label, next, decision, feature, slice_file: file } = plan;
	const known = CHOICES[state]?.(decision) ?? OTHER_CHOICES;
	const trial = trialIn(root, plan);
	const choices = trial === null ? known : [...known, DROP];
	const asks = choices.find((one) => one.grants !== null)?.grants ?? null;
	const own = { feature, file: fileOf(root, file), asks };
	const scope = askedAbout(root, { ...own, toApprove: plan.toApprove });
	// Also where a yes proves nothing, as before the pull request: no question comes later.
	const beside = asks === "accept" ? besideIn(root, own.file) : [];
	const notes = [...plan.decisionNotes, ...beside];
	const question = wordsOf(plan, { decision, choices, scope });
	const text = withTold(question, { lead: plan.lead, decisionNotes: notes });
	return {
		label,
		state,
		...own,
		choices,
		scope,
		...(trial === null ? {} : { trial }),
		...asked(text, choices, [
			cycleShardId(root),
			headOf(root),
			state,
			label,
			next,
			[Object.entries(scope.contracts ?? {}), scope.commits],
			// A yes given before a note was there is none to the question that holds it.
			...notes,
		]),
	};
};

/** The decision that `plan` asks for in the worktree of `repo`, asked in `window` now: the
    text of its contracts is kept until it is answered. When it was answered already, it is
    about the text of now, which the developer reads this time. */
export const askNow = (
	repo: Repo,
	plan: Plan,
	window: Repo,
): Decision | null => {
	const { root } = repo;
	const decision = dueDecision(root, plan);
	if (decision?.scope?.contracts === undefined) return decision;
	const { id, scope } = decision;
	if (![repo, window].some((one) => isAnsweredIn(one, id))) {
		rememberAsked(root, scope);
		return decision;
	}
	rememberAsked(root, scopeNow(scope));
	return decisionOf(root, plan);
};

/** Whether an answer to the decision `id` is there, kept or not. */
const isAnsweredIn = (repo: Repo, id: string): boolean =>
	chainOf(readAnswerOf(repo).last)
		.flatMap(({ questions }) => questions)
		.some(({ header, answer }) => header === id && answer !== null);

/** The slice file `file` of a plan in `root` as a real path. */
const fileOf = (root: AbsPath, file: string | null): string | null =>
	file === null ? null : realPosix(resolve(root, file));

/** The id of the decision that `key` names, and its question as it is asked. */
const asked = (
	text: string,
	choices: readonly Choice[],
	key: readonly unknown[],
): Pick<Decision, "id" | "asked"> => {
	const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
	const id = `${hash.slice(0, 8)}.d`;
	const question = {
		question: text,
		header: id,
		multiSelect: false,
		options: choices.map(({ label, description }, at) => ({
			label: numbered(label, at),
			description,
		})),
	};
	return { id, asked: JSON.stringify({ questions: [question] }) };
};

/** An interrupted session, the decision how its step goes on, and what was chosen; null
    while nothing was. */
export type Unfinished = Interruption & {
	readonly decision: Decision;
	readonly chosen: Way | null;
	/** The uncommitted files that are not the run's own, which the decision names. */
	readonly strange: readonly string[];
};

type Way = "resume" | "anew";

/** The way on that the label `picked` chooses, or null when it is no choice. */
export const wayOf = (
	decision: Decision,
	picked: string | null,
): Way | null => {
	const found = choicePicked(decision, picked);
	if (found === RESUME) return "resume";
	return found === ANEW || found === GO_ON ? "anew" : null;
};

/** Whether the label `picked` says that the developer finishes the work first. */
export const isToFinish = (decision: Decision, picked: string): boolean =>
	choicePicked(decision, picked) === FINISH;

const filesText = (count: number): string =>
	count === 1
		? "1 uncommitted file is in the worktree"
		: `${count} uncommitted files are in the worktree`;

/** The files that `odin run` has no record of leaving, `count` of them. */
export const strangeText = (count: number): string => {
	const files =
		count === 1 ? "1 uncommitted file" : `${count} uncommitted files`;
	return `odin run has no record of leaving ${files} in this worktree, and another window may still be working on ${count === 1 ? "it" : "them"}`;
};

const interruptedDecision = (
	root: AbsPath,
	{ label, feature, slice_file }: Plan,
	{ turn: { step, tried }, why, isResumable }: Interruption,
	strange: readonly string[],
): Decision => {
	const { changed, untracked } = readRepo(root).facts;
	const others =
		strange.length === 0
			? ""
			: ` But ${strangeText(strange.length)}: the session goes over that too.`;
	const lead = `${label}: the session of ${step.stage} was interrupted (${why}); ${filesText(changed + untracked)}.${others}`;
	const text = isResumable
		? `${lead} Resume it, or start the step anew?`
		: `${lead} It cannot be resumed: its transcript is gone. Start the step anew?`;
	const choices = interruptedOptions(isResumable).map((name) => WAYS[name]);
	return {
		label,
		state: INTERRUPTED,
		feature,
		file: fileOf(root, slice_file),
		choices,
		...asked(text, choices, [
			cycleShardId(root),
			INTERRUPTED,
			step.id,
			step.turn,
			tried,
			isResumable,
			strange,
		]),
	};
};

/** The interrupted session of the step `plan` in the worktree at `root`, or null. An
    answer that is there and cannot be read is a Stopped, not a choice still owed. */
export const unfinishedIn = (
	root: AbsPath,
	log: RunLog,
	plan: Plan,
	env: NodeJS.ProcessEnv,
): Unfinished | null => {
	const found = interruptionOf(log, plan, env);
	if (found === null) return null;
	const { strange } = atStart(root, log.left());
	const decision = interruptedDecision(root, plan, found, strange);
	const chosen = chosenIn(root, decision, "after its session was interrupted");
	return { ...found, decision, chosen, strange };
};

/** The way on that the developer chose at `root`, or null; a Stopped when the answer there
    cannot be read. `when` ends the words that say what cannot be told. */
const chosenIn = (
	root: AbsPath,
	decision: Decision,
	when: string,
): Way | null => {
	const { problem } = readAnswerOf(readRepo(root));
	if (problem !== undefined)
		throw new Stopped(
			`cannot tell how ${decision.label} is to go on ${when}: ${problem}; delete that file, then run odin run ${worktreeFlag(root)} again`,
		);
	return wayOf(decision, answeredIn(root, decision));
};

/** The uncommitted files that are not the run's own, and the decision whether a new
    session goes over them. */
export type StrangeWork = {
	readonly strange: readonly string[];
	readonly decision: Decision;
	/** Whether the developer let a session go over them. */
	readonly isAllowed: boolean;
};

/** The decision whether a new session for `plan` goes over the work at `root` that is not
    the run's own, or null when there is none, or no session can start there. */
const strangeDecision = (
	{ commonDir }: Pick<Home, "commonDir">,
	root: AbsPath,
	log: RunLog,
	plan: Plan,
): Pick<StrangeWork, "strange" | "decision"> | null => {
	if (plan.kind !== "agent") return null;
	// No session ever starts in the main checkout.
	if (realPosix(gitDirOf(root)) === realPosix(commonDir)) return null;
	const { head, strange } = atStart(root, log.left());
	if (strange.length === 0) return null;
	const { label, feature, slice_file, state, next } = plan;
	const newest = log.newest();
	const choices = [GO_ON, FINISH];
	const decision = {
		label,
		state: UNCOMMITTED,
		feature,
		file: fileOf(root, slice_file),
		choices,
		...asked(
			`${label}: ${strangeText(strange.length)}. Go on over this work with a new session, or stop so that you finish it first?`,
			choices,
			[
				cycleShardId(root),
				UNCOMMITTED,
				head,
				state,
				label,
				next,
				newest?.step.id,
				newest?.tried,
				strange,
			],
		),
	};
	return { strange, decision };
};

/** The uncommitted work that `odin run` asks about before a new session for `plan` starts
    in the worktree of `repo`, or null. */
export const strangeWorkIn = (
	repo: Home,
	log: RunLog,
	plan: Plan,
): StrangeWork | null => {
	const { root } = repo;
	const found = strangeDecision(repo, root, log, plan);
	if (found === null) return null;
	const when = "over the uncommitted work in its worktree";
	return {
		...found,
		isAllowed: chosenIn(root, found.decision, when) !== null,
	};
};

/** The plan in `root`, of the feature that `named` (`--feature <slug>`) gives; with none
    given and two features on its branch, that of the one that ran last. */
export const planIn = (
	repo: Home,
	root: AbsPath,
	named: readonly string[] = [],
): Plan => {
	try {
		return planAt(root, named);
	} catch (error) {
		if (named.length > 0) throw error;
		const label = logAt(repo, root).read().turns.at(-1)?.step.label;
		const [feature] = label?.split(" ") ?? [];
		if (feature === undefined) throw error;
		return planAt(root, ["--feature", feature]);
	}
};

/** The label of the answer kept in `root` for `decision`, or null. */
const answeredIn = (root: AbsPath, { id }: Decision): string | null => {
	const { last } = readAnswerOf(readRepo(root));
	return last?.decision?.id === id ? (last.questions[0]?.answer ?? null) : null;
};

/** The same, or null when it is asked how a step goes on and it is no way on. */
const settledIn = (root: AbsPath, decision: Decision): string | null => {
	const picked = answeredIn(root, decision);
	// A product choice that was settled is asked no more, so one that is asked is open.
	const isOpen =
		decision.state === NIGHT_CHOICE ||
		(isCarriedOut(decision.state) && wayOf(decision, picked) === null);
	return isOpen ? null : picked;
};

/** Keeps the word of the developer on a product choice of the night, when `chosen` is one. */
const keepRuling = (
	path: string,
	{ night }: Decision,
	chosen: Choice | null,
): void => {
	const to = chosen?.to;
	if (night !== undefined && to !== undefined) ruleChoice(path, night, to);
};

/** Keeps what the developer said to a decision that a night must not go past
    (run-said.ts). How a step goes on over uncommitted work, and a product choice of the
    night, have their own rules. */
const keepWord = (
	repo: Home,
	path: string,
	{
		decision,
		chosen,
		...said
	}: Pick<Said, "picked" | "at"> & {
		readonly decision: Decision;
		readonly chosen: Choice | null;
		readonly given: string;
	},
): void => {
	const { state, label, feature, asks = null } = decision;
	if (state === NIGHT_CHOICE || state === UNCOMMITTED) return;
	const kind = kindOf(chosen);
	// Words that are no way on from an interrupted session leave it as it was.
	if (state === INTERRUPTED && kind === "no") return;
	const at = { folder: logAt(repo, path).root, root: path };
	const files = filesOf(decision);
	keepSaid(at, { ...said, kind, label, feature, asks, files });
};

const kindOf = (chosen: Choice | null): Said["kind"] => {
	if (chosen === NOT_NOW) return "later";
	return chosen === null || chosen === CHANGES || chosen === DROP ? "no" : "go";
};

/** The files that a yes to the decision would be about; none for the whole feature. */
const filesOf = ({ asks, file, scope }: Decision): readonly string[] => {
	if (asks === "approve") return Object.keys(scope?.contracts ?? {});
	return file === null ? [] : [file];
};

/** Does at once what only the answer itself can say: null when `chosen` says nothing such. */
const doneAtOnce = (
	path: string,
	{ trial }: Decision,
	chosen: Choice | null,
): string | null =>
	chosen === DROP && trial !== undefined ? dropTrial(path, trial) : null;

/** Whether the label `picked` settles the product choice of the night that is asked. */
export const isRuling = (decision: Decision, picked: string): boolean =>
	choicePicked(decision, picked)?.to !== undefined;

/** The plan at `root` (planIn); null when a run that never did a step there stopped: it
    left nothing to lose. But one that stopped at a decision of one of two features on the
    branch left that, and only the call that named it knew which. */
const planOrNull = (
	repo: Home,
	{ root, file }: { readonly root: AbsPath; readonly file: AbsPath },
	named: readonly string[],
): Plan | null => {
	try {
		return planIn(repo, root, named);
	} catch (error) {
		if (!(error instanceof Stopped) || existsSync(file)) throw error;
		if (error instanceof WhichFeature)
			throw new Stopped(
				`cannot tell which feature may owe a decision (${error.message}): odin run ${worktreeFlag(root)} --feature <slug> --dry-run shows what one of them waits for`,
			);
		return null;
	}
};

/** What the worktree at `root` owes, or null: no `odin run` was there, one is there now,
    or it has no work in progress. `named` picks one of two features on its branch
    (planIn). Throws a Stopped when that cannot be told. */
export const idleAt = (
	repo: Home,
	root: AbsPath,
	env: NodeJS.ProcessEnv,
	named: readonly string[] = [],
): Idle | null => {
	const log = logAt(repo, root);
	if (!existsSync(log.root) || isFollowed(log)) return null;
	const since = statSync(log.root).mtimeMs;
	const plan = planOrNull(repo, { root, file: log.file }, named);
	if (plan === null || plan.state === "start") return null;
	const found = interruptionOf(log, plan, env);
	const decision =
		found === null
			? (strangeDecision(repo, root, log, plan)?.decision ??
				dueDecision(root, plan))
			: interruptedDecision(
					root,
					plan,
					found,
					atStart(root, log.left()).strange,
				);
	const answered = decision === null ? null : settledIn(root, decision);
	const { label, state } = plan;
	const elsewhere = elsewhereOf(plan);
	return { label, state, decision, elsewhere, since, answered };
};

/** What `plan` says of a question asked in another window, or null. */
const elsewhereOf = (plan: Plan): string | null =>
	plan.kind === "person" && plan.state === QUESTION_OPEN ? plan.decision : null;

type Found = { readonly path: string; readonly decision: Decision };

/** A decision as the call names it: its id, and its feature as `--feature <slug>`, or
    nothing. */
type Named = { readonly id: string; readonly named: readonly string[] };

/** The worktree that owes the decision `id` now. */
const ownerOf = (
	repo: Home,
	{ id, named }: Named,
	env: NodeJS.ProcessEnv,
): Found => {
	const problems: string[] = [];
	for (const path of pathsOf(repo)) {
		try {
			const decision = idleAt(repo, path, env, named)?.decision;
			if (decision?.id === id) return { path, decision };
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			problems.push(`${path}: ${why}`);
		}
	}
	throw new Stopped(
		`no decision has the id ${id} now: it was carried out, its commit, its step, its contract or its uncommitted files changed, or a run works there; nothing was kept. odin run --questions lists the open ones`,
		problems,
	);
};

type Answered = NonNullable<ReturnType<typeof readAnswerOf>["last"]>;

/** Refuses a panel that answered two decisions or more. */
const onlyDecisionIn = ({ questions }: Answered): void => {
	const ids = questions.flatMap(({ header }) =>
		header !== null && isDecisionId(header) ? [header] : [],
	);
	if (ids.length > 1)
		throw new Stopped(
			`one panel answered ${ids.length} decisions (${ids.join(", ")}), so nothing was kept: ask each in a panel of its own, then give its answer again`,
		);
};

/** The window's own answer to `decision`, as its hook kept it; null when its last answer
    is to something else, or is one that keepDecision wrote: nobody was asked again, so it
    says nothing of the text of now. `isFresh` says whether it still counts. */
const heard = (from: Repo, { id }: Decision, now: number) => {
	const { last, problem } = readAnswerOf(from);
	if (problem !== undefined) throw new Stopped(`${problem}; nothing was kept`);
	const question = last?.questions.find(({ header }) => header === id);
	if (last === undefined || question?.answer == null) return null;
	if (last.decision !== undefined) return null;
	const isWithin = (windowMs: number): boolean =>
		isFreshHere(last, realPosix(from.root), { now, windowMs });
	// One of any age that is not this window's own.
	if (!isWithin(Number.POSITIVE_INFINITY)) return null;
	const isFresh = isWithin(ANSWER_WINDOW_MS);
	return { last, question, picked: question.answer, isFresh };
};

/** The same, when it counts. Two decisions answered in one panel are refused: keeping
    the one would lose the other. */
const heardInTime = (found: ReturnType<typeof heard>) => {
	if (found === null || !found.isFresh) return null;
	onlyDecisionIn(found.last);
	return found;
};

/** Why nothing was kept of `found`, what the window at `root` heard to `id`, and the way
    on. An old answer never counts: what it approved may have changed since. */
const unheard = (
	found: ReturnType<typeof heard>,
	{ root, id }: { readonly root: string; readonly id: string },
): Stopped => {
	const why =
		found === null
			? `the developer's last answer in ${root} is not to ${id}, so nothing was kept: ask it there`
			: `the developer's answer to ${id} in ${root} ${lateText(found.last)}, so nothing was kept: ask it there again`;
	return new Stopped(
		`${why} with AskUserQuestion, with ${id} as the header, then give the answer again`,
	);
};

/** The choice whose label, word for word as it was asked, is `picked`; else null. */
const choicePicked = (
	{ choices }: Pick<Decision, "choices">,
	picked: string | null,
): Choice | null =>
	choices.find((one, at) => numbered(one.label, at) === picked) ?? null;

/** The choice that the label `picked`, as the hook saw it, is: only Odin's own label,
    word for word ("1. Accept"). Null for any other, translated or renumbered. `given`,
    the window's word for it, must not name another number. */
const choiceOf = (
	{ id, choices }: Decision,
	picked: string,
	given: string,
): Choice | null => {
	const number = numberOf(picked);
	const said = numberOf(given);
	if (said !== null && said !== number)
		throw new Stopped(
			`the developer picked "${picked}" for ${id}, not "${given}"; nothing was kept`,
		);
	return choicePicked({ choices }, picked);
};

/** Whether `kept`, the answer kept already, is the one `given` names. */
const isSame = (kept: string | null, given: string): boolean =>
	kept !== null &&
	(kept === given ||
		(numberOf(given) !== null && numberOf(kept) === numberOf(given)));

/** The answer `before` that is given once more, such as by a window that did not see the end
    of the first call, or with the words that were missing then, which are kept. */
const keptAgain = (
	from: Repo,
	{ path, decision }: Found,
	{
		before,
		given,
		now,
	}: { readonly before: string; readonly given: string; readonly now: number },
): Kept => {
	const chosen = choiceOf(decision, before, given);
	const isWordless = needsWords(chosen, given);
	if (chosen === CHANGES && !isWordless) {
		const at = new Date(now).toISOString();
		keepWord(from, path, { decision, chosen, picked: before, given, at });
	}
	const kept = { path, decision, choice: before };
	return { ...kept, earlier: null, done: null, isWordless };
};

/** Keeps the developer's answer `given` to the decision `id`, asked in the window at
    `from`, as the human answer of the worktree it is about, and of no other. */
export const keepDecision = (
	from: Repo,
	{
		id,
		named,
		given,
		now,
		env,
	}: Named & {
		readonly given: string;
		readonly now: number;
		readonly env: NodeJS.ProcessEnv;
	},
): Kept => {
	const { path, decision } = ownerOf(from, { id, named }, env);
	const seen = heard(from, decision, now);
	const found = heardInTime(seen);
	const before = answeredIn(path, decision);
	if (found === null) {
		if (before === null || !isSame(before, given))
			throw unheard(seen, { root: from.root, id });
		return keptAgain(from, { path, decision }, { before, given, now });
	}
	const { last, picked } = found;
	const chosen = choiceOf(decision, picked, given);
	const done = doneAtOnce(path, decision, chosen);
	keepRuling(path, decision, chosen);
	keepWord(from, path, { decision, chosen, picked, given, at: last.at });
	const owner = readRepo(path);
	const kept = keptAs(found, { path, decision, chosen });
	putAnswer(owner, withKept(kept, carriedBy(kept, readAnswerOf(owner).last)));
	const who = {
		window: last.session_id ?? null,
		open: () => openSessions({ cwd: path, env }),
	};
	dropIdPanels(owner, id, who);
	if (realPosix(owner.gitDir) !== realPosix(from.gitDir)) {
		takeAnswer(from, last, id);
		dropIdPanels(from, id, who);
	}
	const earlier = before ?? replacedBy(last, id);
	return {
		path,
		decision,
		choice: picked,
		earlier: earlier === picked ? null : earlier,
		done,
		isWordless: needsWords(chosen, given),
	};
};

/** Whether `given` asks for changes and does not say which. */
const needsWords = (chosen: Choice | null, given: string): boolean =>
	chosen === CHANGES && wordsIn(given) === null;

/** A kept decision: the label that was picked, and the other one that was given to it
    before, or null. */
type Kept = Found & {
	readonly choice: string;
	readonly earlier: string | null;
	/** What keeping it did at once, in words; null for nothing. */
	readonly done: string | null;
	/** Whether it asks for changes without a word of which. */
	readonly isWordless: boolean;
};

/** The other answer to `id` that the hook put `last` in the place of, or null. */
const replacedBy = ({ before }: LastAnswer, id: string): string | null =>
	chainOf(before).find(({ decision }) => decision?.id === id)?.questions[0]
		?.answer ?? null;

/** The kept decision that `old`, the answer that `kept` takes the place of, is or carries,
    and that is about something else than `kept`; undefined for none. */
const carriedBy = (
	kept: LastAnswer,
	old: LastAnswer | undefined,
): LastAnswer | undefined => {
	const aboutOf = ({ decision }: LastAnswer): string =>
		JSON.stringify([
			decision?.asks,
			decision?.feature,
			decision?.file,
			Object.keys(decision?.contracts ?? {}),
		]);
	return chainOf(old).find(
		(one) => one.decision !== undefined && aboutOf(one) !== aboutOf(kept),
	);
};

/** The answer `found` as it is kept for the worktree at `path`: with the decision it is
    to, what it may prove, and what that is about. */
const keptAs = (
	{ last, question, picked }: NonNullable<ReturnType<typeof heard>>,
	{ path, decision, chosen }: Found & { readonly chosen: Choice | null },
): LastAnswer => {
	const { id, state, feature, file, asks = null, scope } = decision;
	const grants = chosen?.grants ?? null;
	return {
		at: last.at,
		session_id: last.session_id ?? null,
		worktree: path,
		questions: [{ ...question, answer: picked }],
		decision: {
			...{ id, state, feature, file, grants },
			...(asks === null ? {} : { asks, ...scope }),
		},
	};
};
