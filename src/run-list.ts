// run-list.ts: `odin run --questions`, every open question of the repository's worktrees,
// oldest first, read from their run logs (run-fleet.ts) and never stored. It starts and
// changes nothing. Exit 0: no open question. Exit 1: a person answers. Exit 2: a worktree
// cannot be told, so the list may lack one: the lines, with a row for that worktree, are
// then the diagnostics of the broken envelope.
//
// Importable: listQuestions, LIST_SCHEMA.

import { basename } from "node:path";
import { type CommandResult, schema } from "./contract.ts";
import { fleetOf, type Gone, goneLogs, type Place } from "./run-fleet.ts";
import type { Newest } from "./run-log.ts";
import { idOf, questionText } from "./run-show.ts";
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

const questionRow =
	(now: number) =>
	({ path, state: { turn, asked } }: In<"open">, index: number): string =>
		[
			` ${index + 1}. ${nameOf(turn)}, asked ${agoText(now - askedAt(turn))}, id ${idOf(turn.step)}, in ${path}`,
			questionText({ step: turn.step, asked }).trimEnd(),
		].join("\n");

const goneRow = ({ folder, turn }: Gone): string =>
	turn === null
		? `Gone: the run log of a worktree that is not there now, and it cannot be read: ${folder}`
		: `Gone: ${nameOf(turn)} (id ${idOf(turn.step)}) is out of reach, since its worktree is not there now (removed, moved, made again, or on a drive that is away); its run log is ${folder}`;

type Found = {
	readonly open: readonly In<"open">[];
	readonly working: readonly In<"working">[];
	readonly unknown: readonly In<"unknown">[];
	readonly gone: readonly Gone[];
};

const headOf = ({ open, gone }: Found): string => {
	if (open.length > 0) return countText(open.length);
	return gone.length === 0
		? "no open question"
		: "no open question in a worktree that is there";
};

const workingLine = (working: Found["working"]): string => {
	const all = working.map(
		({ path, state }) => `${nameOf(state.turn)}, in ${path}`,
	);
	return `Working: ${all.join("; ") || "nothing"}`;
};

const rowsOf = (found: Found, now: number): readonly string[] => [
	...found.open.map(questionRow(now)),
	...found.unknown.map(({ path, state }) => `${basename(path)}: ${state.why}`),
	workingLine(found.working),
	...found.gone.map(goneRow),
];

const dataOf = ({ open, working, gone }: Found) => ({
	questions: open.map(({ path, state: { turn, asked } }) => ({
		id: idOf(turn.step),
		label: turn.step.label,
		stage: turn.step.stage,
		worktree: path,
		asked_at: new Date(askedAt(turn)).toISOString(),
		asked,
	})),
	working: working.map(({ path, state: { turn } }) => ({
		label: turn.step.label,
		stage: turn.step.stage,
		worktree: path,
	})),
	gone: gone.map(goneRow),
});

/** The list, for the repository of `repo` at `now` (ms). */
export const listQuestions = (repo: Repo, now: number): CommandResult => {
	const places = fleetOf(repo);
	const found: Found = {
		open: ofKind(places, "open").toSorted(
			(a, b) => askedAt(a.state.turn) - askedAt(b.state.turn),
		),
		working: ofKind(places, "working"),
		unknown: ofKind(places, "unknown"),
		gone: goneLogs(repo),
	};
	const rows = rowsOf(found, now);
	const { length: open } = found.open;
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
			id: TEXT,
			...WHERE,
			asked_at: TEXT,
			/** The input of AskUserQuestion as JSON, or the words as they came. */
			asked: TEXT,
		}),
	),
	working: schema.array(schema.object(WHERE)),
	gone: schema.array(TEXT),
});
