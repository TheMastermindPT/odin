// open-asks.ts: the questions to the developer that are open in one worktree. The cycle
// hook (hooks/record-cycle-event.mjs) stores one marker per question in
// `<git-common-dir>/odin/asks/*.json`, with its time, session and worktree, when it is
// asked, and removes it when it is answered. A question that was dismissed, or whose
// session was stopped, leaves its marker, so a marker alone does not say "open".
//
// A question has ended when the session that asked it did something itself afterwards:
// an `edit` or a `stage` cycle record of that session, not made inside a subagent. Every
// other record says nothing about it, so the question stays open:
//   - a record of another session in the same worktree;
//   - a `brief`, `dispatch` or `agent-done`, and a subagent's own edit (`agent_id`):
//     agents of the asking session run on while the question waits;
//   - a `decision`: one message may ask two questions, and the first answer does not
//     settle the second;
//   - any record, when the marker names no session.
// Whether a session still lives is in no file odin can rely on (a stopped background
// session can be opened again, question and all), so an abandoned question stays open:
// the age, the session and the marker's path let a person tell.
//
// Importable: openAsks, OpenAsk, AskPlace.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { CycleRecord } from "../skills/_shared/cycle-timing.mjs";
import { DETACHED, readWorktreeCycles } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";

export type AskPlace = {
	/** The worktree's realPosix top folder. */
	readonly worktree: string;
	readonly branch: string;
	readonly commonDir: string;
};

export type OpenAsk = {
	/** When it was asked (ms). */
	readonly at: number;
	/** The session that asked, or null when its marker names none. */
	readonly session: string | null;
	/** The marker file, absolute, with `/`. */
	readonly marker: string;
};

type Asks = {
	/** Newest first. */
	readonly asks: readonly OpenAsk[];
	/** Why it cannot be told which of `asks` are open, or null when all are. */
	readonly untold: string | null;
	/** What could not be read. */
	readonly diagnostics: readonly string[];
};

type Marker = OpenAsk & { readonly worktree: string };
type Problem = { readonly problem: string };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const sameWorktree = (a: string, b: string): boolean =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** A marker's ask time (ms): the hook stores epoch ms; an ISO time is read too. */
const askedMs = (at: unknown): number =>
	typeof at === "number" || typeof at === "string"
		? new Date(at).getTime()
		: Number.NaN;

/** The session a marker names, or null for none (absent, null or empty). */
const sessionOf = (value: unknown): string | null | Problem => {
	if ((value ?? "") === "") return null;
	return typeof value === "string"
		? value
		: { problem: "its session_id is no text" };
};

/** One marker file, null when it names no worktree, or why it cannot be read. */
const readMarker = (file: string): Marker | Problem | null => {
	let stored: { at?: unknown; worktree?: unknown; session_id?: unknown } | null;
	try {
		stored = JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		return { problem: messageOf(error) };
	}
	if (typeof stored?.worktree !== "string") return null;
	const at = askedMs(stored.at);
	if (Number.isNaN(at)) return { problem: "no ask time" };
	const session = sessionOf(stored.session_id);
	if (session !== null && typeof session === "object") return session;
	const marker = file.replaceAll("\\", "/");
	return { worktree: realPosix(stored.worktree), at, session, marker };
};

/** The marker files under `<common>/odin/asks/`, or why they cannot be listed. */
const markerFiles = (commonDir: string): string[] | Problem => {
	const dir = join(commonDir, "odin", "asks");
	if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return [];
	try {
		return readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.map((name) => join(dir, name));
	} catch (error) {
		return { problem: messageOf(error) };
	}
};

/** The markers of the worktree, newest first, and what could not be read. */
const storedAsks = (place: AskPlace) => {
	const files = markerFiles(place.commonDir);
	if ("problem" in files)
		return {
			asks: [],
			diagnostics: [`ask markers unreadable: ${files.problem}`],
		};
	const diagnostics: string[] = [];
	const asks: OpenAsk[] = [];
	for (const file of files) {
		const marker = readMarker(file);
		if (marker === null) continue;
		if ("problem" in marker)
			diagnostics.push(
				`ask marker ${basename(file)} unreadable: ${marker.problem}`,
			);
		else if (sameWorktree(marker.worktree, place.worktree)) asks.push(marker);
	}
	return { asks: asks.sort((a, b) => b.at - a.at), diagnostics };
};

const OWN_WORK: ReadonlySet<unknown> = new Set(["edit", "stage"]);

/** True for a record that the session's main thread made itself. */
const isOwnWork = (rec: CycleRecord): boolean =>
	OWN_WORK.has(rec.event) && typeof rec.agent_id !== "string";

/** True when `rec` shows that the question `ask` has ended. */
const ends = (rec: CycleRecord, ask: OpenAsk): boolean =>
	ask.session !== null &&
	rec.session === ask.session &&
	isOwnWork(rec) &&
	Date.parse(String(rec.time)) > ask.at;

const cyclesOf = ({
	commonDir,
	worktree,
	branch,
}: AskPlace): readonly CycleRecord[] =>
	readWorktreeCycles(commonDir, worktree, branch === DETACHED ? null : branch)
		.records;

/** The questions open in the worktree, newest first (see the header). When its cycle
    log cannot be read, `untold` says why and `asks` holds every stored question. */
export const openAsks = (place: AskPlace): Asks => {
	const { asks, diagnostics } = storedAsks(place);
	if (asks.length === 0) return { asks, untold: null, diagnostics };
	try {
		const records = cyclesOf(place);
		const open = asks.filter((ask) => !records.some((rec) => ends(rec, ask)));
		return { asks: open, untold: null, diagnostics };
	} catch (error) {
		const untold = `cycle log unreadable: ${messageOf(error)}`;
		return { asks, untold, diagnostics: [...diagnostics, untold] };
	}
};
