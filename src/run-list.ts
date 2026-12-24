// run-list.ts: `odin run --questions`, what waits for the developer in the repository's
// worktrees, oldest first and never stored: every open question of a session, read from
// the run logs (run-fleet.ts), and every decision that no session asked, which `odin next`
// gives for each worktree where an `odin run` was and none is now (run-decision.ts). A
// step whose session was interrupted is such a decision (its stage is `interrupted`), and
// so is one that would go over uncommitted work not its own (`uncommitted`). A worktree
// where a run can go on is named too; one that `odin run` would not start beside the
// features at work (run-overlap.ts) is the question it asks then (stage `overlap`), or is
// held, with the reason; that comes before the decision the worktree owes, as in
// `odin run`. An overlap question answered with "One after the other" stays in the list as
// answered while it is the same question. A question that another window asked in a
// worktree, and may have left open when it closed, has a line with the way out
// (`elsewhere`): it is no open question of `odin run`, and nothing goes on there. It starts and changes nothing. Exit 0: no open question. Exit 1: a person
// answers, or an answer is not carried out yet. Exit 2: a worktree cannot be told, so the list
// may lack one: the lines, with a row for that worktree, are then the diagnostics of the
// broken envelope.
//
// Importable: listQuestions, LIST_SCHEMA.

import { existsSync } from "node:fs";
import { basename } from "node:path";
import { type CommandResult, schema } from "./contract.ts";
import { type Idle, idleAt, isCarriedOut } from "./run-decision.ts";
import {
	fleetOf,
	type Gone,
	goneLogs,
	isFollowed,
	logAt,
	type Place,
} from "./run-fleet.ts";
import { runningPaths } from "./run-limit.ts";
import type { Newest } from "./run-log.ts";
import {
	featureAt,
	type Gate,
	gateStart,
	isLeftForLater,
	isStarted,
	ONE_AFTER,
} from "./run-overlap.ts";
import { overlapQuestion } from "./run-overlap-stop.ts";
import { renamedNote } from "./run-renamed.ts";
import { idOf, questionText } from "./run-show.ts";
import { goOnCommand } from "./run-target.ts";
import type { Repo } from "./status-git.ts";

type Kind = Place["state"]["kind"];
type In<K extends Kind> = Place & {
	readonly state: Extract<Place["state"], { kind: K }>;
};

const ofKind = <K extends Kind>(
	places: readonly Place[],
	kind: K,
): readonly In<K>[] =>
	places.filter((place): place is In<K> => place.state.kind === kind);

const MIN_MS = 60_000;

/** `12 min ago`. */
const agoText = (ms: number): string => {
	const minutes = Math.floor(ms / MIN_MS);
	if (minutes < 1) return "just now";
	if (minutes < 120) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
};

/** When the turn asked (ms); when it started, if the log does not say. */
const askedAt = ({ askedAt: at, step }: Newest): number => {
	const ms = Date.parse(at ?? "");
	return Number.isNaN(ms) ? step.since : ms;
};

const nameOf = ({ step }: Newest): string => `${step.label} ${step.stage}`;

const countText = (count: number): string =>
	count === 1 ? "1 question waits for you" : `${count} questions wait for you`;

type Row = {
	readonly label: string;
	readonly stage: string;
	readonly worktree: string;
};

/** Something that waits for the developer. */
type Waiting = Row & {
	readonly kind: "question" | "decision" | "overlap";
	readonly id: string;
	/** When it was asked, or the run stopped for it (ms). */
	readonly at: number;
	readonly asked: string;
	/** The answer a decision has, while it is not carried out, or that an overlap question
	    has while the same feature is at work beside it; else null. */
	readonly answered: string | null;
	/** How it is answered, when that is not `--answer-to`. */
	readonly how?: string;
};

const rowOf = (path: string, { step }: Newest): Row => ({
	label: step.label,
	stage: step.stage,
	worktree: path,
});

const askedIn = ({ path, state: { turn, asked } }: In<"open">): Waiting => ({
	...rowOf(path, turn),
	kind: "question",
	id: idOf(turn.step),
	at: askedAt(turn),
	asked,
	answered: null,
});

type Found = {
	readonly waiting: readonly Waiting[];
	readonly working: readonly Row[];
	/** Where `odin run` can go on. */
	readonly ready: readonly Row[];
	/** One line for each feature that needs one at work. */
	readonly held: readonly string[];
	/** One line for each question that another window asked, or left open. */
	readonly elsewhere: readonly string[];
	/** One line for each worktree that cannot be told. */
	readonly unknown: readonly string[];
	/** One line for each feature that a renamed branch hides (run-renamed.ts). */
	readonly notes: readonly string[];
	readonly gone: readonly Gone[];
};

const NOTHING = {
	waiting: [],
	working: [],
	ready: [],
	held: [],
	elsewhere: [],
	unknown: [],
	notes: [],
};

/** The worktree of a run that is not going on, and what tells how it would start. */
type At = {
	readonly repo: Repo;
	readonly worktree: string;
	readonly now: number;
};

/** What `odin run` would do at the start in `worktree`, beside the features at work. */
const gateAt = ({ repo, worktree, now }: At): Gate => {
	const home = { commonDir: repo.commonDir, root: worktree };
	if (isStarted(logAt(repo, worktree).root, featureAt(worktree)))
		return { kind: "go", lines: [] };
	const others = runningPaths(home);
	return gateStart(home, { own: worktree, others, window: repo, now });
};

/** What stops a run at its start in the worktree, before any decision; null for nothing. */
const gatedIn = (
	at: At,
	{ label, since }: Idle,
): Pick<Found, "held" | "waiting"> | null => {
	const { worktree } = at;
	const gate = gateAt(at);
	if (gate.kind === "go") return null;
	if (gate.kind === "depends")
		return { held: [`Stopped: ${label}: ${gate.reason}`], waiting: [] };
	const question = overlapQuestion(gate, { name: label, own: worktree });
	const row = { label, stage: "overlap", worktree, at: since };
	const one = { ...row, ...question, kind: "overlap" } as const;
	if (!isLeftForLater(at.repo, gate.id))
		return { held: [], waiting: [{ ...one, answered: null }] };
	const how = `Answered: do not ask it again, unless the developer now wants both at once. Then: ${question.how}`;
	return { held: [], waiting: [{ ...one, how, answered: ONE_AFTER }] };
};

type Gated = NonNullable<ReturnType<typeof gatedIn>>;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The same, with a line in `unknown` when the pair check cannot be told: the decision
    that the worktree owes is listed all the same. */
const gateOrWhy = (
	at: At,
	idle: Idle,
): (Gated & Pick<Found, "unknown">) | null => {
	try {
		const gated = gatedIn(at, idle);
		return gated === null ? null : { ...gated, unknown: [] };
	} catch (error) {
		const why = `${basename(at.worktree)}: ${messageOf(error)}`;
		return { held: [], waiting: [], unknown: [why] };
	}
};

/** The decision that the worktree owes. */
const decisionIn = (
	worktree: string,
	{ label, decision, since: at, answered }: Idle,
): readonly Waiting[] => {
	if (decision === null) return [];
	const { id, asked, state } = decision;
	const stage = isCarriedOut(state) ? state : "decision";
	const row = { label, stage, worktree };
	return [{ ...row, kind: "decision", id, at, asked, answered }];
};

/** What a worktree owes in which nothing runs, in the order that `odin run` asks it. */
const owedIn = (at: At, idle: Idle): Omit<Found, "gone"> => {
	const { worktree } = at;
	const { label, state } = idle;
	const gated = gateOrWhy(at, idle);
	const decided = decisionIn(worktree, idle);
	const elsewhere = elsewhereIn(idle);
	if (gated === null && decided.length + elsewhere.length === 0)
		return { ...NOTHING, ready: [{ label, stage: state, worktree }] };
	const { held, waiting: asked, unknown } = gated ?? NOTHING;
	const waiting = [...asked, ...decided];
	return { ...NOTHING, held, unknown, elsewhere, waiting };
};

const elsewhereIn = ({ label, elsewhere }: Idle): readonly string[] =>
	elsewhere === null ? [] : [`Waiting: ${label}: ${elsewhere}`];

/** What a worktree with no open question and no session at work holds. */
const idleIn = (at: At, env: NodeJS.ProcessEnv): Omit<Found, "gone"> => {
	const { repo, worktree } = at;
	try {
		const log = logAt(repo, worktree);
		if (isFollowed(log)) {
			const label = log.newest()?.step.label ?? basename(worktree);
			const stage = "between two steps";
			return { ...NOTHING, working: [{ label, stage, worktree }] };
		}
		const idle = idleAt(repo, worktree, env);
		if (idle !== null) return owedIn(at, idle);
		const hidden = existsSync(log.root) && featureAt(worktree) === null;
		const note = hidden ? renamedNote(worktree, log) : null;
		return note === null ? NOTHING : { ...NOTHING, notes: [`Note: ${note}`] };
	} catch (error) {
		const why = messageOf(error);
		return { ...NOTHING, unknown: [`${basename(worktree)}: ${why}`] };
	}
};

const foundIn = (repo: Repo, now: number, env: NodeJS.ProcessEnv): Found => {
	const places = fleetOf(repo);
	const idle = ofKind(places, "idle").map(({ path }) =>
		idleIn({ repo, worktree: path, now }, env),
	);
	const working = ofKind(places, "working");
	const unknown = ofKind(places, "unknown");
	return {
		waiting: [
			...ofKind(places, "open").map(askedIn),
			...idle.flatMap((one) => one.waiting),
		].toSorted((a, b) => a.at - b.at),
		working: [
			...working.map(({ path, state }) => rowOf(path, state.turn)),
			...idle.flatMap((one) => one.working),
		],
		ready: idle.flatMap((one) => one.ready),
		held: idle.flatMap((one) => one.held),
		elsewhere: idle.flatMap((one) => one.elsewhere),
		unknown: [
			...unknown.map(({ path, state }) => `${basename(path)}: ${state.why}`),
			...idle.flatMap((one) => one.unknown),
		],
		notes: idle.flatMap((one) => one.notes),
		gone: goneLogs(repo),
	};
};

/** What is to do about something that has an answer, for a caller in `from`. */
const thenText = ({ kind, stage, worktree }: Waiting, from: Repo): string => {
	const { words: run } = goOnCommand(worktree, from);
	if (kind === "overlap") return `When the other feature is done: ${run}`;
	// How a step goes on is carried out by the run itself, as it was chosen.
	return isCarriedOut(stage) ? run : `Carry it out, then ${run}`;
};

/** Where the list is read, and when (ms). */
type Seen = { readonly from: Repo; readonly now: number };

const waitingRow =
	({ from, now }: Seen) =>
	(one: Waiting, index: number): string => {
		const { label, stage, worktree, at, answered } = one;
		const head = ` ${index + 1}. ${label} ${stage}, asked ${agoText(now - at)}, id ${one.id}, in ${worktree}`;
		const done =
			answered === null
				? []
				: [`    answered already: ${answered}. ${thenText(one, from)}`];
		return [head, ...done, questionText(one).trimEnd()].join("\n");
	};

const goneRow = ({ folder, turn }: Gone): string =>
	turn === null
		? `Gone: the run log of a worktree that is not there now, and it cannot be read: ${folder}`
		: `Gone: ${nameOf(turn)} (id ${idOf(turn.step)}) is out of reach, since its worktree is not there now (removed, moved, made again, or on a drive that is away); its run log is ${folder}`;

/** `1 question may be open in another window`. */
const elsewhereText = (count: number): string =>
	`${count === 1 ? "1 question" : `${count} questions`} may be open in another window`;

const headOf = ({ waiting, elsewhere, gone }: Found): string => {
	const open = waiting.filter(({ answered }) => answered === null).length;
	const done = waiting.length - open;
	const { length: away } = elsewhere;
	const others = away === 0 ? [] : [elsewhereText(away)];
	if (open + away > 0)
		return [...(open === 0 ? [] : [countText(open)]), ...others].join("; ");
	if (done > 0)
		return `no open question; ${done === 1 ? "1 answer is" : `${done} answers are`} not carried out yet`;
	return gone.length === 0
		? "no open question"
		: "no open question in a worktree that is there";
};

const workingLine = (working: Found["working"]): string => {
	const all = working.map(
		({ label, stage, worktree }) => `${label} ${stage}, in ${worktree}`,
	);
	return `Working: ${all.join("; ") || "nothing"}`;
};

const readyRow =
	({ from }: Seen) =>
	({ label, stage, worktree }: Row): string =>
		`Stopped: ${label} (${stage}); it can go on with ${goOnCommand(worktree, from).words}`;

const rowsOf = (found: Found, seen: Seen): readonly string[] => [
	...found.held,
	...found.waiting.map(waitingRow(seen)),
	...found.elsewhere,
	...found.unknown,
	workingLine(found.working),
	...found.ready.map(readyRow(seen)),
	...found.notes,
	...found.gone.map(goneRow),
];

const dataOf = (found: Found) => ({
	questions: found.waiting.map(({ at, how = null, ...one }) => ({
		...one,
		how,
		asked_at: new Date(at).toISOString(),
	})),
	working: found.working,
	ready: found.ready,
	held: [...found.held],
	elsewhere: [...found.elsewhere],
	notes: [...found.notes],
	gone: found.gone.map(goneRow),
});

/** The list, for the repository of `repo` at `now` (ms), with the sessions of `env`. */
export const listQuestions = (
	repo: Repo,
	now: number,
	env: NodeJS.ProcessEnv,
): CommandResult => {
	const found = foundIn(repo, now, env);
	const rows = rowsOf(found, { from: repo, now });
	const open = found.waiting.length + found.elsewhere.length;
	const { length: unknown } = found.unknown;
	if (unknown > 0)
		return {
			status: "broken",
			summary: `cannot tell every open question: ${unknown} worktree${unknown === 1 ? "" : "s"} cannot be told`,
			diagnostics: [
				...(open === 0 ? [] : [headOf(found)]),
				...rows.flatMap((row) => row.split("\n")),
			],
		};
	const summary = headOf(found);
	return {
		status: "ok",
		exitCode: open === 0 ? 0 : 1,
		summary,
		data: dataOf(found),
		text: `${[summary, ...rows].join("\n")}\n`,
	};
};

const TEXT = schema.string();
const WHERE = { label: TEXT, stage: TEXT, worktree: TEXT };

export const LIST_SCHEMA = schema.object({
	questions: schema.array(
		schema.object({
			kind: schema.oneOfValues(["question", "decision", "overlap"]),
			id: TEXT,
			...WHERE,
			asked_at: TEXT,
			/** The input of AskUserQuestion as JSON, or the words as they came. */
			asked: TEXT,
			answered: schema.oneOf(TEXT, schema.null()),
			/** How it is answered, when that is not `--answer-to`. */
			how: schema.oneOf(TEXT, schema.null()),
		}),
	),
	working: schema.array(schema.object(WHERE)),
	ready: schema.array(schema.object(WHERE)),
	/** A feature that needs one at work: the reason. */
	held: schema.array(TEXT),
	/** A question another window asked, or left open when it closed, and the way out. */
	elsewhere: schema.array(TEXT),
	/** A feature that a renamed branch hides; it stops nothing. */
	notes: schema.array(TEXT),
	gone: schema.array(TEXT),
});
