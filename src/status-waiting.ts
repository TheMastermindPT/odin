// status-waiting.ts — who a worktree waits on, for `odin status --all`, the first that
// holds:
//   human    an open question: the newest ask marker the cycle hook stored in
//            `<git-common-dir>/odin/asks/*.json` (a PreToolUse of AskUserQuestion; its
//            PostToolUse removes it) whose `worktree` is this one (realPosix, any letter
//            case on win32), asked after the worktree's newest dated cycle record of
//            any event (cycles.mjs readWorktreeCycles: its own shard, and the legacy
//            log's lines of its branch). A marker that names no worktree is not this
//            worktree's; one that cannot be read is a diagnostic, never skipped quietly;
//   lead     a pending chain handoff, or a next step to reconcile, approve or
//            re-approve a lead-reviewed file (`.odin/artifacts/**`, `.odin/decisions/**`,
//            `docs/maps/**`, `docs/spec/**`, `docs/adr/**`);
//   unknown  neither, or an ask whose cycle log cannot be read (it may be answered or
//            not: never shown as waiting on a human), with a diagnostic.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DETACHED, readWorktreeCycles } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { Handoff } from "./status-activity.ts";
import { isLeadPath } from "./status-base.ts";
import type { Next } from "./status-next.ts";

export type Waiting =
	| { readonly who: "human"; readonly asked_at: string }
	| { readonly who: "lead"; readonly reason: string }
	| { readonly who: "unknown"; readonly reason: string };

export type WaitingInput = {
	/** The worktree's realPosix top folder. */
	readonly worktree: string;
	readonly branch: string;
	readonly commonDir: string;
	readonly handoff: Handoff;
	readonly next: Next;
};

const LEAD_ACTIONS: ReadonlySet<string> = new Set([
	"reconcile",
	"approve",
	"re-approve",
]);

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const sameWorktree = (a: string, b: string): boolean =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** A marker's ask time (ms): the hook stores epoch ms; an ISO time is read too. */
const askedMs = (at: unknown): number => {
	if (typeof at === "number") return at;
	return typeof at === "string" ? Date.parse(at) : Number.NaN;
};

/** One marker file: its worktree and ask time, null when it names no worktree, or why
    it cannot be read. */
const readMarker = (
	file: string,
): { worktree: string; at: number } | { problem: string } | null => {
	let marker: { at?: unknown; worktree?: unknown } | null;
	try {
		marker = JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		return { problem: messageOf(error) };
	}
	if (typeof marker?.worktree !== "string") return null;
	const at = askedMs(marker.at);
	if (Number.isNaN(at)) return { problem: "no ask time" };
	return { worktree: realPosix(marker.worktree), at };
};

/** The marker files under `<common>/odin/asks/`, or why they cannot be listed. */
const markerFiles = (input: WaitingInput): string[] | { problem: string } => {
	const dir = join(input.commonDir, "odin", "asks");
	if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return [];
	try {
		return readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.map((name) => join(dir, name));
	} catch (error) {
		return { problem: messageOf(error) };
	}
};

type Asks = { readonly newest: number | null; readonly diagnostics: string[] };

/** The newest ask time of this worktree among the stored markers. */
const newestAsk = (input: WaitingInput): Asks => {
	const files = markerFiles(input);
	if ("problem" in files)
		return {
			newest: null,
			diagnostics: [`ask markers unreadable: ${files.problem}`],
		};
	const diagnostics: string[] = [];
	const times: number[] = [];
	for (const file of files) {
		const marker = readMarker(file);
		if (marker === null) continue;
		if ("problem" in marker)
			diagnostics.push(`ask marker ${file} unreadable: ${marker.problem}`);
		else if (sameWorktree(marker.worktree, input.worktree))
			times.push(marker.at);
	}
	return {
		newest: times.length > 0 ? Math.max(...times) : null,
		diagnostics,
	};
};

/** The worktree's newest dated cycle record (ms), or null; throws when unreadable. */
const newestCycle = (input: WaitingInput): number | null => {
	const branch = input.branch === DETACHED ? null : input.branch;
	const { records } = readWorktreeCycles(
		input.commonDir,
		input.worktree,
		branch,
	);
	const times = records
		.map((rec) => Date.parse(String(rec.time)))
		.filter((ms) => !Number.isNaN(ms));
	return times.length > 0 ? Math.max(...times) : null;
};

/** True for a next step that is the lead's: on a lead-reviewed file. */
const isLeadStep = (next: Next): boolean =>
	LEAD_ACTIONS.has(next.action) &&
	next.target !== null &&
	isLeadPath(next.target);

const leadReason = ({ handoff, next }: WaitingInput): string | null => {
	if (handoff.status === "pending") return `pending handoff: ${handoff.next}`;
	return isLeadStep(next) ? `${next.action} ${next.target}` : null;
};

/** Whether the newest ask `asked` (ms) is still open (no dated cycle record since), or
    why that cannot be told. */
const openState = (
	input: WaitingInput,
	asked: number,
): boolean | { unreadable: string } => {
	try {
		const since = newestCycle(input);
		return since === null || asked > since;
	} catch (error) {
		return { unreadable: `cycle log unreadable: ${messageOf(error)}` };
	}
};

/** Who the worktree waits on (see the header), and what could not be read. */
export const waitingOn = (
	input: WaitingInput,
): { waiting: Waiting; diagnostics: readonly string[] } => {
	const { newest, diagnostics } = newestAsk(input);
	const open = newest === null ? false : openState(input, newest);
	if (typeof open === "object") {
		diagnostics.push(open.unreadable);
		return {
			waiting: { who: "unknown", reason: `open ask: ${open.unreadable}` },
			diagnostics,
		};
	}
	if (newest !== null && open)
		return {
			waiting: { who: "human", asked_at: new Date(newest).toISOString() },
			diagnostics,
		};
	const lead = leadReason(input);
	return {
		waiting:
			lead === null
				? { who: "unknown", reason: "no open question or lead step" }
				: { who: "lead", reason: lead },
		diagnostics,
	};
};

/** How long ago `at` (ISO) was at `now`: `<n>s`, `<n>m`, `<n>h` or `<n>d`, + ` ago`. */
export const agoText = (at: string, now: number = Date.now()): string => {
	const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
};

/** The card text of `waiting`. */
export const waitingText = (waiting: Waiting, now?: number): string =>
	waiting.who === "human"
		? `human (asked ${agoText(waiting.asked_at, now)})`
		: waiting.who;
