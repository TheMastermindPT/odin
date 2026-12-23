// run-list.ts: `odin run --questions`, what waits for the developer in the repository's
// worktrees, oldest first and never stored: every open question of a session, read from
// the run logs (run-fleet.ts), and every decision that no session asked, which `odin next`
// gives for each worktree where an `odin run` was and none is now (run-decision.ts). A
// step whose session was interrupted is such a decision (its stage is `interrupted`), and
// so is one that would go over uncommitted work not its own (`uncommitted`). A
// worktree where a run can go on is named too. It starts and changes nothing. Exit 0: no
// open question. Exit 1: a person answers. Exit 2: a worktree cannot be told, so the list
// may lack one: the lines, with a row for that worktree, are then the diagnostics of the
// broken envelope.
//
// Importable: listQuestions, LIST_SCHEMA.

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
import type { Newest } from "./run-log.ts";
import { idOf, questionText } from "./run-show.ts";
import { worktreeFlag } from "./run-target.ts";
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
	readonly kind: "question" | "decision";
	readonly id: string;
	/** When it was asked, or the run stopped for it (ms). */
	readonly at: number;
	readonly asked: string;
	/** The answer a decision has, while it is not carried out; else null. */
	readonly answered: string | null;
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
	/** One line for each worktree that cannot be told. */
	readonly unknown: readonly string[];
	readonly gone: readonly Gone[];
};

const NOTHING = { waiting: [], working: [], ready: [], unknown: [] };

/** What a worktree owes in which nothing runs. */
const owedIn = (worktree: string, idle: Idle): Omit<Found, "gone"> => {
	const { label, state, decision, since: at, answered } = idle;
	if (decision === null)
		return { ...NOTHING, ready: [{ label, stage: state, worktree }] };
	const { id, asked } = decision;
	const stage = isCarriedOut(decision.state) ? decision.state : "decision";
	const row = { label, stage, worktree };
	return {
		...NOTHING,
		waiting: [{ ...row, kind: "decision", id, at, asked, answered }],
	};
};

/** What a worktree with no open question and no session at work holds. */
const idleIn = (
	repo: Repo,
	worktree: string,
	env: NodeJS.ProcessEnv,
): Omit<Found, "gone"> => {
	try {
		const log = logAt(repo, worktree);
		if (isFollowed(log)) {
			const label = log.newest()?.step.label ?? basename(worktree);
			const stage = "between two steps";
			return { ...NOTHING, working: [{ label, stage, worktree }] };
		}
		const idle = idleAt(repo, worktree, env);
		return idle === null ? NOTHING : owedIn(worktree, idle);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { ...NOTHING, unknown: [`${basename(worktree)}: ${why}`] };
	}
};

const foundIn = (repo: Repo, env: NodeJS.ProcessEnv): Found => {
	const places = fleetOf(repo);
	const idle = ofKind(places, "idle").map(({ path }) =>
		idleIn(repo, path, env),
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
		unknown: [
			...unknown.map(({ path, state }) => `${basename(path)}: ${state.why}`),
			...idle.flatMap((one) => one.unknown),
		],
		gone: goneLogs(repo),
	};
};

const waitingRow =
	(now: number) =>
	(one: Waiting, index: number): string => {
		const { label, stage, worktree, at, answered } = one;
		// How a step goes on is carried out by the run itself, as it was chosen.
		const first = isCarriedOut(stage) ? "" : "Carry it out, then ";
		const head = ` ${index + 1}. ${label} ${stage}, asked ${agoText(now - at)}, id ${one.id}, in ${worktree}`;
		const done =
			answered === null
				? []
				: [
						`    answered already: ${answered}. ${first}odin run ${worktreeFlag(worktree)}`,
					];
		return [head, ...done, questionText(one).trimEnd()].join("\n");
	};

const goneRow = ({ folder, turn }: Gone): string =>
	turn === null
		? `Gone: the run log of a worktree that is not there now, and it cannot be read: ${folder}`
		: `Gone: ${nameOf(turn)} (id ${idOf(turn.step)}) is out of reach, since its worktree is not there now (removed, moved, made again, or on a drive that is away); its run log is ${folder}`;

const headOf = ({ waiting, gone }: Found): string => {
	if (waiting.length > 0) return countText(waiting.length);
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

const readyRow = ({ label, stage, worktree }: Row): string =>
	`Stopped: ${label} (${stage}); it can go on with odin run ${worktreeFlag(worktree)}`;

const rowsOf = (found: Found, now: number): readonly string[] => [
	...found.waiting.map(waitingRow(now)),
	...found.unknown,
	workingLine(found.working),
	...found.ready.map(readyRow),
	...found.gone.map(goneRow),
];

const dataOf = ({ waiting, working, ready, gone }: Found) => ({
	questions: waiting.map(({ at, ...one }) => ({
		...one,
		asked_at: new Date(at).toISOString(),
	})),
	working,
	ready,
	gone: gone.map(goneRow),
});

/** The list, for the repository of `repo` at `now` (ms), with the sessions of `env`. */
export const listQuestions = (
	repo: Repo,
	now: number,
	env: NodeJS.ProcessEnv,
): CommandResult => {
	const found = foundIn(repo, env);
	const rows = rowsOf(found, now);
	const { length: open } = found.waiting;
	const { length: unknown } = found.unknown;
	if (unknown > 0)
		return {
			status: "broken",
			summary: `cannot tell every open question: ${unknown} worktree${unknown === 1 ? "" : "s"} cannot be told`,
			diagnostics: [
				...(open === 0 ? [] : [countText(open)]),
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
			kind: schema.oneOfValues(["question", "decision"]),
			id: TEXT,
			...WHERE,
			asked_at: TEXT,
			/** The input of AskUserQuestion as JSON, or the words as they came. */
			asked: TEXT,
			answered: schema.oneOf(TEXT, schema.null()),
		}),
	),
	working: schema.array(schema.object(WHERE)),
	ready: schema.array(schema.object(WHERE)),
	gone: schema.array(TEXT),
});
