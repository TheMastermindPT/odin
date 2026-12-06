// board-waiting.ts — "Is anything waiting on me?": the Waiting on you section of
// `odin board`'s page (copy spec section 3). In order: an agent's open question, a map
// step blocked on the human, a started or finished step whose plan is not (or no
// longer) approved, then a worktree's pending approval or reconcile, deduped by its
// normalised target (several worktrees can share one gitignored `.odin/`), never one
// the map's drift already covers. The map items listed here are recorded, so the
// effort's progress never lists them again.

import { norm, stepLabel } from "./board-copy.ts";
import type { Drift } from "./board-drift.ts";
import {
	drawer,
	type Html,
	h,
	itemRow,
	label,
	mono,
	NOTHING,
	pair,
	plural,
	RING,
	section,
	span,
	strong,
} from "./board-html-parts.ts";
import {
	dependsPair,
	idPair,
	issuePair,
	planPair,
	statusPair,
} from "./board-items.ts";
import type { BoardRow, MapBoard } from "./board-read.ts";
import type { Ctx } from "./board-view.ts";
import type { MapItem } from "./map-file.ts";
import { agoText } from "./status-waiting.ts";

export type WaitKind =
	| "question"
	| "blocked"
	| "approval"
	| "worktree-approval"
	| "reconcile";

type Entry = { readonly kind: WaitKind; readonly html: Html };

/** What waits on the human, and the map items among it. */
export type Waiting = {
	readonly entries: readonly Entry[];
	readonly itemIds: ReadonlySet<string>;
};

const questionOf = (row: BoardRow, ctx: Ctx): Entry[] => {
	const waiting = row.waiting_on;
	if (row.state !== "ok" || waiting?.who !== "human") return [];
	const step = stepLabel(row, ctx.view);
	const ago = span(agoText(waiting.asked_at, ctx.now));
	const sentence =
		step === null
			? h`An agent on ${strong(row.name)} asked you a question (${ago}).`
			: h`An agent working on ${strong(step)} asked you a question (${ago}).`;
	const details = drawer([
		pair("checkout", mono(row.name)),
		pair("asked at", span(waiting.asked_at)),
		pair("feature", mono(row.feature ?? "none")),
	]);
	return [
		{
			kind: "question",
			html: itemRow(RING.doing, sentence, label("warn", "Question"), details),
		},
	];
};

const blockedOf = (item: MapItem, board: MapBoard): Html =>
	itemRow(
		RING.blocked,
		h`${strong(item.title)} is blocked and waiting on your decision.`,
		label("err", "Blocked"),
		drawer([
			idPair(item),
			pair("owner", span("human")),
			...planPair(item.ref),
			...dependsPair(item, board.items),
			...issuePair(item, board),
		]),
	);

const STATUS_PHRASE: ReadonlyMap<string, string> = new Map([
	["doing", "in progress"],
	["review", "ready for review"],
	["done", "marked finished"],
]);

type RefDrift = Extract<Drift, { readonly ref: string }>;

const approvalOf = (d: RefDrift, item: MapItem, board: MapBoard): Html => {
	const status = STATUS_PHRASE.get(item.status) ?? item.status;
	const reopens = d.approval === "reopens";
	const sentence = reopens
		? h`${strong(item.title)} is ${status}, but its plan changed after approval and needs a fresh look.`
		: h`${strong(item.title)} is ${status}, but its plan hasn't been approved yet.`;
	return itemRow(
		RING.doing,
		sentence,
		label("warn", reopens ? "Needs re-approval" : "Needs approval"),
		drawer([
			idPair(item),
			statusPair(item),
			pair("plan file", mono(d.ref)),
			pair("approval", span(d.approval), "warn"),
			...dependsPair(item, board.items),
			...issuePair(item, board),
		]),
	);
};

/** The map's entries: blocked-on-human steps, then unapproved started work. */
const mapEntries = (
	board: MapBoard,
	itemIds: Set<string>,
	covered: Set<string>,
): Entry[] => {
	const blocked = board.items
		.filter((i) => i.status === "blocked" && i.owner === "human")
		.map((item): Entry => {
			itemIds.add(item.id);
			return { kind: "blocked", html: blockedOf(item, board) };
		});
	const approvals = board.drift.flatMap((d): Entry[] => {
		const item = board.items.find((i) => i.id === d.item);
		if (!("ref" in d) || item === undefined) return [];
		itemIds.add(item.id);
		covered.add(norm(d.ref));
		return [{ kind: "approval", html: approvalOf(d, item, board) }];
	});
	return [...blocked, ...approvals];
};

type LeadCopy = {
	readonly kind: WaitKind;
	readonly right: Html;
	readonly sentence: (subject: Html) => Html;
};

const LEAD_COPY: ReadonlyMap<string, LeadCopy> = new Map([
	[
		"approve",
		{
			kind: "worktree-approval",
			right: label("warn", "Needs approval"),
			sentence: (s: Html) => h`The plan for ${s} is ready for your approval.`,
		},
	],
	[
		"re-approve",
		{
			kind: "worktree-approval",
			right: label("warn", "Needs re-approval"),
			sentence: (s: Html) =>
				h`The plan for ${s} changed after approval and needs a fresh look.`,
		},
	],
	[
		"reconcile",
		{
			kind: "reconcile",
			right: label("err", "Needs attention"),
			sentence: (s: Html) =>
				h`${s} has a state mismatch to fix before continuing.`,
		},
	],
]);

const worktreeEntry = (row: BoardRow, copy: LeadCopy, ctx: Ctx): Entry => {
	const next = row.next;
	const subject = strong(stepLabel(row, ctx.view) ?? row.feature ?? row.name);
	const details = drawer([
		pair("checkout", mono(row.name)),
		pair("action", span(next?.action ?? "")),
		...(next?.target ? [pair("file", mono(next.target))] : []),
		pair("detail", span(next?.reason ?? "")),
	]);
	const ring = copy.kind === "reconcile" ? RING.blocked : RING.doing;
	return {
		kind: copy.kind,
		html: itemRow(ring, copy.sentence(subject), copy.right, details),
	};
};

/** Each worktree's pending approval or reconcile, branch-owning rows first. */
const worktreeEntries = (ctx: Ctx, covered: Set<string>): Entry[] => {
	const pending = ctx.view.board.worktrees.filter(
		(r) => r.state === "ok" && r.next !== null && LEAD_COPY.has(r.next.action),
	);
	const ordered = [
		...pending.filter((r) => r.current_by === "branch"),
		...pending.filter((r) => r.current_by !== "branch"),
	];
	return ordered.flatMap((row) => {
		const copy = LEAD_COPY.get(row.next?.action ?? "");
		const key = row.next?.target ? norm(row.next.target) : row.name;
		if (copy === undefined || covered.has(key)) return [];
		covered.add(key);
		return [worktreeEntry(row, copy, ctx)];
	});
};

/** Everything that waits on the human, in the spec's order. */
export const waitingOf = (ctx: Ctx): Waiting => {
	const itemIds = new Set<string>();
	const covered = new Set<string>();
	const { view } = ctx;
	const entries = [
		...view.board.worktrees.flatMap((row) => questionOf(row, ctx)),
		...(view.mode === "map" ? mapEntries(view.board, itemIds, covered) : []),
		...worktreeEntries(ctx, covered),
	];
	return { entries, itemIds };
};

/** A kind the Brief's first sentence names when exactly one thing waits. */
export const ONE_WAITING: { readonly [K in WaitKind]: string } = {
	question: "One agent is waiting on your answer.",
	blocked: "One step is blocked and waiting on your decision.",
	approval: "One plan needs your approval.",
	"worktree-approval": "One plan needs your approval.",
	reconcile: "One issue needs your attention before continuing.",
};

export const waitingSection = (waiting: Waiting): Html => {
	const n = waiting.entries.length;
	if (n === 0)
		return section(
			"Waiting on you",
			NOTHING,
			h`<p class="calm-line">Nothing needs you right now.</p>`,
		);
	const rows = waiting.entries.map((e) => e.html);
	return section(
		"Waiting on you",
		plural(n, "item"),
		h`<div class="needs-rail">${rows}</div>`,
		"is-action",
	);
};
