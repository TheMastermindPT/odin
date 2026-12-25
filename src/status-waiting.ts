// status-waiting.ts: who a worktree waits on. `odin board` reads (waitingOn), the first
// that holds:
//   human    an open question of any session in this worktree (asks.mjs owns when
//            one is open), with the newest one's ask time. A marker that names no
//            worktree is not this worktree's; one that cannot be read is a
//            diagnostic, never skipped quietly;
//   lead     a pending chain handoff, or a next step to reconcile, approve or
//            re-approve a lead-reviewed file (`.odin/artifacts/**`, `.odin/decisions/**`,
//            `docs/maps/**`, `docs/spec/**`, `docs/adr/**`);
//   unknown  neither, or an ask whose cycle log cannot be read (it may be answered or
//            not: never shown as waiting on a human), with a diagnostic.
// `odin status --all` also says who moves next when no question is open (moverOf):
//   human    a slice of the row's feature is `awaiting` acceptance;
//   human    the next step is to approve or re-approve a lead-reviewed file, as
//            `odin status` and `odin next` say (the board keeps it as the lead's);
//   lead     any other lead step above;
//   human    a slice's acceptance is `void`: the developer has to accept it again;
//   unknown  what decides it cannot be read: its feature, an ask marker, or a next step
//            to reconcile outside the lead's files;
//   none     nothing in progress in this worktree;
//   agent    any other next step (implement, draft), which is the reason.

import {
	type AskPlace,
	type OpenAsk,
	openAsks,
} from "../skills/_shared/asks.mjs";
import type { Handoff } from "./status-activity.ts";
import { openSlices, type SliceView } from "./status-artifacts.ts";
import { isLeadPath } from "./status-base.ts";
import type { Next } from "./status-next.ts";
import { relative } from "./status-read.ts";

export type Waiting =
	| { readonly who: "human"; readonly asked_at: string }
	| { readonly who: "lead"; readonly reason: string }
	| { readonly who: "unknown"; readonly reason: string };

/** Who moves next in an `--all` row: a `human` with a `reason` has a slice to
    accept or a file to approve. */
export type Mover =
	| Waiting
	| { readonly who: "human" | "agent" | "none"; readonly reason: string };

export type WaitingInput = AskPlace & {
	readonly handoff: Handoff;
	readonly next: Next | null;
};

const LEAD_ACTIONS: ReadonlySet<string> = new Set([
	"reconcile",
	"approve",
	"re-approve",
]);

/** True for a next step that is the lead's: on a lead-reviewed file. */
const isLeadStep = (next: Next | null): next is Next =>
	next !== null &&
	LEAD_ACTIONS.has(next.action) &&
	next.target !== null &&
	isLeadPath(next.target);

const leadReason = ({
	handoff,
	next,
}: Pick<WaitingInput, "handoff" | "next">): string | null => {
	if (handoff.status === "pending") return `pending handoff: ${handoff.next}`;
	return isLeadStep(next) ? `${next.action} ${next.target}` : null;
};

type WaitingRead = {
	readonly waiting: Waiting;
	/** True when a question decides it: one is open, or may be. */
	readonly isAsk: boolean;
	/** The questions that are open, or may be, newest first. */
	readonly asks: readonly OpenAsk[];
	readonly diagnostics: readonly string[];
};

/** Who the worktree waits on (see the header), and what could not be read. */
export const waitingOn = (input: WaitingInput): WaitingRead => {
	const { asks, untold, diagnostics } = openAsks(input);
	const [newest] = asks;
	if (untold !== null)
		return {
			waiting: { who: "unknown", reason: `open ask: ${untold}` },
			isAsk: true,
			asks,
			diagnostics,
		};
	if (newest !== undefined)
		return {
			waiting: { who: "human", asked_at: new Date(newest.at).toISOString() },
			isAsk: true,
			asks,
			diagnostics,
		};
	const lead = leadReason(input);
	return {
		asks,
		waiting:
			lead === null
				? { who: "unknown", reason: "no open question or lead step" }
				: { who: "lead", reason: lead },
		isAsk: false,
		diagnostics,
	};
};

type MoverInput = {
	readonly asked: WaitingRead;
	readonly handoff: Handoff;
	/** The slices of the row's feature that may be built here. */
	readonly slices: readonly SliceView[];
	/** Null when the row's feature cannot be told, with `untold` saying why. */
	readonly next: Next | null;
	readonly untold: readonly string[];
};

/** Steps that leave nothing in progress: a fresh start, a HEAD on no branch, and filing
    odin's own issues. */
const IDLE_ACTIONS: ReadonlySet<string> = new Set([
	"start",
	"checkout",
	"issue",
]);

/** The first of `slices` whose acceptance is `state`, as what the human does. */
const toAccept = (
	slices: readonly SliceView[],
	state: "awaiting" | "void",
): Mover | null => {
	const slice = slices.find((s) => s.acceptance?.state === state);
	if (slice === undefined) return null;
	const why = slice.acceptance?.reason;
	const again = why ? ` again: ${why}` : "";
	return { who: "human", reason: `accept ${slice.file}${again}` };
};

/** Who moves by the next step alone. */
const byStep = ({ asked, next, untold }: MoverInput): Mover => {
	if (next === null)
		return {
			who: "unknown",
			reason: `cannot tell its feature: ${untold.join("; ")}`,
		};
	if (next.action === "reconcile")
		return { who: "unknown", reason: relative(next.reason) };
	const [unread] = asked.diagnostics;
	if (unread !== undefined) return { who: "unknown", reason: relative(unread) };
	if (IDLE_ACTIONS.has(next.action))
		return { who: "none", reason: "nothing in progress in this worktree" };
	const on = next.target === null ? "" : ` ${next.target}`;
	return { who: "agent", reason: `${next.action}${on}` };
};

/** True when the lead's step is a file only the developer can approve. */
const isToApprove = ({ handoff, next }: MoverInput): boolean =>
	handoff.status !== "pending" &&
	(next?.action === "approve" || next?.action === "re-approve");

/** Who moves next in an `--all` row (see the header). */
export const moverOf = (input: MoverInput): Mover => {
	const { asked, handoff, slices, next } = input;
	if (asked.isAsk) {
		const { waiting } = asked;
		return waiting.who === "unknown"
			? { ...waiting, reason: relative(waiting.reason) }
			: waiting;
	}
	const awaiting = toAccept(slices, "awaiting");
	if (awaiting !== null) return awaiting;
	const lead = leadReason({ handoff, next });
	if (lead !== null)
		return isToApprove(input)
			? { who: "human", reason: lead }
			: { who: "lead", reason: lead };
	return toAccept(openSlices(slices), "void") ?? byStep(input);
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
export const waitingText = (waiting: Mover, now?: number): string => {
	if ("asked_at" in waiting)
		return `human (asked ${agoText(waiting.asked_at, now)})`;
	return waiting.who === "lead" || waiting.who === "none"
		? waiting.who
		: `${waiting.who} (${waiting.reason})`;
};
