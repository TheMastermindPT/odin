// run-decision.ts: the decisions of `odin run` that no session asked, such as whether the
// developer accepts a slice. Nothing is stored for them: `odin next` gives them again for
// as long as they are owed, so a closed window loses none. One is
//   named      by an id, `3f9a1c2e.d`, made of the worktree, the step and its commit, so
//              it stays the same until that changes;
//   asked      as an input of AskUserQuestion whose header is the id;
//   answered   in the window, whose cycle hook keeps the answer with that header, whatever
//              the language or the words of the question (hooks/record-cycle-event.mjs);
//   kept       by keepDecision: the answer moves from the window's checkout to the worktree
//              that it is about, with `decision`, which says what it may prove
//              (skills/_shared/approval.mjs answerFor). An answer the hook did not see is
//              refused: what a program says of the developer is no proof.
// Doing what was decided is not done here: `odin run` never accepts or approves.
//
// Importable: planAt, decisionOf, isDecisionId, idleAt, keepDecision, Decision, Idle.

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
	ANSWER_WINDOW_MS,
	isFreshHere,
	type KeptDecision,
	type LastAnswer,
} from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { toEnvelope } from "./contract.ts";
import { nextCommand } from "./next.ts";
import { dropAnswer, putAnswer, readAnswerOf } from "./run-answer.ts";
import { isFollowed, logAt, pathsOf } from "./run-fleet.ts";
import { type Plan, planOf, Stopped } from "./run-step.ts";
import { type Repo, readRepo } from "./status-git.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** An option of the question, and what picking it proves. */
type Choice = {
	readonly label: string;
	readonly description: string;
	readonly grants: KeptDecision["grants"];
};

export type Decision = {
	readonly id: string;
	readonly label: string;
	readonly state: string;
	readonly feature: string | null;
	/** The slice file it is about (a real path); null for the whole feature. */
	readonly file: string | null;
	readonly choices: readonly Choice[];
	/** The input of AskUserQuestion as JSON. */
	readonly asked: string;
};

/** What a worktree owes in which nothing runs. */
export type Idle = {
	readonly label: string;
	readonly state: string;
	/** The decision it waits for; null when `odin run` can go on there. */
	readonly decision: Decision | null;
	/** About when the last run there ended (ms). */
	readonly since: number;
	/** The answer it has already, to a decision that is still owed; else null. */
	readonly answered: string | null;
};

const DECISION_ID = /^[0-9a-f]{8}\.d$/;

export const isDecisionId = (text: string): boolean => DECISION_ID.test(text);

/** What `odin next ...args` says in the worktree at `root`, checked (run-step.ts). */
export const planAt = (root: string, args: readonly string[]): Plan =>
	planOf(toEnvelope(nextCommand, nextCommand.run(args, { cwd: root })));

const choice = (
	label: string,
	description: string,
	grants: Choice["grants"] = null,
): Choice => ({ label, description, grants });

const ACCEPT = choice("Accept", "The result is right as it is", "accept");
const CHANGES = choice("Request changes", "Say what must be different");
const APPROVE = choice(
	"Approve",
	"The contract is right as written",
	"approve",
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

const OTHER_CHOICES = [
	choice("Go on", "Do what it says"),
	choice("Not now", "Leave it as it is"),
];

/** States that are no decision to list: a question asked in another window, which is
    answered there, and a worktree with no work in progress. */
const NOT_OURS = new Set(["question-open", "start"]);

const questionOf = (
	{ label, state }: Plan,
	decision: string,
	choices: readonly Choice[],
): string =>
	Object.hasOwn(CHOICES, state) && choices.includes(ACCEPT)
		? `${label}: do you accept the result? (${decision})`
		: `${label}: ${decision}`;

/** The decision that `plan` asks for in the worktree at `root`, or null for none. */
export const decisionOf = (root: string, plan: Plan): Decision | null => {
	if (plan.kind !== "person" || NOT_OURS.has(plan.state)) return null;
	const { state, label, next, decision, feature, slice_file: file } = plan;
	const key = JSON.stringify([cycleShardId(root), state, label, next]);
	const id = `${createHash("sha256").update(key).digest("hex").slice(0, 8)}.d`;
	const choices = CHOICES[state]?.(decision) ?? OTHER_CHOICES;
	const question = {
		question: questionOf(plan, decision, choices),
		header: id,
		multiSelect: false,
		options: choices.map(({ label, description }) => ({ label, description })),
	};
	return {
		id,
		label,
		state,
		feature,
		file: file === null ? null : realPosix(resolve(root, file)),
		choices,
		asked: JSON.stringify({ questions: [question] }),
	};
};

/** The plan in `root`; with two features on its branch, that of the one that ran last. */
const planIn = (repo: Home, root: string): Plan => {
	try {
		return planAt(root, []);
	} catch (error) {
		const label = logAt(repo, root).read().turns.at(-1)?.step.label;
		const [feature] = label?.split(" ") ?? [];
		if (feature === undefined) throw error;
		return planAt(root, ["--feature", feature]);
	}
};

/** The label of the answer kept in `root` for `decision`, or null. */
const answeredIn = (root: string, { id }: Decision): string | null => {
	const { last } = readAnswerOf(readRepo(root));
	return last?.decision?.id === id ? (last.questions[0]?.answer ?? null) : null;
};

/** The plan at `root`; null when a run that never did a step there stopped: it left
    nothing to lose. */
const planOrNull = (repo: Home, root: string, file: string): Plan | null => {
	try {
		return planIn(repo, root);
	} catch (error) {
		if (error instanceof Stopped && !existsSync(file)) return null;
		throw error;
	}
};

/** What the worktree at `root` owes, or null: no `odin run` was there, one is there now,
    or it has no work in progress. Throws a Stopped when that cannot be told. */
export const idleAt = (repo: Home, root: string): Idle | null => {
	const log = logAt(repo, root);
	if (!existsSync(log.root) || isFollowed(log)) return null;
	const since = statSync(log.root).mtimeMs;
	const plan = planOrNull(repo, root, log.file);
	if (plan === null || plan.state === "start") return null;
	const decision = decisionOf(root, plan);
	const answered = decision === null ? null : answeredIn(root, decision);
	return { label: plan.label, state: plan.state, decision, since, answered };
};

type Found = { readonly path: string; readonly decision: Decision };

/** The worktree that owes the decision `id` now. */
const ownerOf = (repo: Home, id: string): Found => {
	const problems: string[] = [];
	for (const path of pathsOf(repo)) {
		try {
			const decision = idleAt(repo, path)?.decision;
			if (decision?.id === id) return { path, decision };
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			problems.push(`${path}: ${why}`);
		}
	}
	throw new Stopped(
		`no decision has the id ${id} now: it was carried out, its commit or its step changed, or a run works there; nothing was kept. odin run --questions lists the open ones`,
		problems,
	);
};

type Answered = NonNullable<ReturnType<typeof readAnswerOf>["last"]>;

/** The question `id` of the window's fresh answer `last`, when it was answered. */
const questionIn = (
	last: Answered | undefined,
	from: Repo,
	id: string,
	now: number,
) => {
	const clock = { now, windowMs: ANSWER_WINDOW_MS };
	if (last === undefined || !isFreshHere(last, realPosix(from.root), clock))
		return undefined;
	const question = last.questions.find(({ header }) => header === id);
	return question?.answer === null ? undefined : question;
};

/** The window's own answer to `decision`, as its hook kept it. */
const heard = (from: Repo, { id }: Decision, now: number) => {
	const { last, problem } = readAnswerOf(from);
	if (problem !== undefined) throw new Stopped(`${problem}; nothing was kept`);
	const question = questionIn(last, from, id, now);
	if (last !== undefined && question?.answer != null)
		return { last, question, picked: question.answer };
	throw new Stopped(
		`the developer's last answer in ${from.root} is not to ${id}, so nothing was kept: ask it there with AskUserQuestion, with ${id} as the header, then give the answer again`,
	);
};

/** The choice that was made: the option the hook saw picked. An option in the
    developer's language is none of ours, and then `given` says which one it stands for. */
const choiceOf = (
	{ id, choices }: Decision,
	picked: string,
	given: string,
): Choice | null => {
	const named = (label: string) => choices.find((one) => one.label === label);
	const own = named(picked);
	if (own !== undefined && own.label !== given)
		throw new Stopped(
			`the developer picked "${picked}" for ${id}, not "${given}"; nothing was kept`,
		);
	return own ?? (picked === "other" ? null : (named(given) ?? null));
};

/** Keeps the developer's answer `given` to the decision `id`, asked in the window at
    `from`, as the human answer of the worktree it is about, and of no other. */
export const keepDecision = (
	from: Repo,
	{
		id,
		given,
		now,
	}: {
		readonly id: string;
		readonly given: string;
		readonly now: number;
	},
): Found & { readonly choice: string } => {
	const { path, decision } = ownerOf(from, id);
	// Given twice, such as by a window that did not see the end of the first call.
	if (answeredIn(path, decision) === given)
		return { path, decision, choice: given };
	const { last, question, picked } = heard(from, decision, now);
	const chosen = choiceOf(decision, picked, given);
	const answer = chosen?.label ?? "other";
	const { state, feature, file } = decision;
	const kept: LastAnswer = {
		at: last.at,
		session_id: last.session_id ?? null,
		worktree: path,
		questions: [{ ...question, answer }],
		decision: { id, state, feature, file, grants: chosen?.grants ?? null },
	};
	const owner = readRepo(path);
	putAnswer(owner, kept);
	if (realPosix(owner.gitDir) !== realPosix(from.gitDir))
		dropAnswer(from, last);
	return { path, decision, choice: answer };
};
