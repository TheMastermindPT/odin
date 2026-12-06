// board-agents.ts — "What is each agent doing right now?": one row per worktree on
// `odin board`'s page (copy spec section 4), urgent first and stable within a tier,
// named by its branch (never its path). Its sentence says the step it is on and its
// stage, that it waits on the human or the lead, or that it has no step of its own; its
// right label its health; its drawer the technical detail and its last commits.

import {
	behindOf,
	classifyRow,
	conflicted,
	dirtyPhrase,
	type Kind,
	overlapped,
	stagePhrase,
	stepLabel,
} from "./board-copy.ts";
import {
	commitsOf,
	dot,
	type Html,
	h,
	itemRow,
	joined,
	label,
	mono,
	NOTHING,
	pair,
	plural,
	type Status,
	section,
	span,
	strong,
} from "./board-html-parts.ts";
import type { BoardRow, Fleet } from "./board-read.ts";
import type { Ctx } from "./board-view.ts";
import { agoText } from "./status-waiting.ts";

type Line = { readonly text: Html; readonly right: Html };

const APPROVALS: ReadonlySet<string> = new Set(["approve", "re-approve"]);

/** The health label of a readable row: conflict, overlap, behind, else `fallback`. */
const health = (row: BoardRow, fleet: Fleet, fallback: Html): Html => {
	if (conflicted(row)) return label("err", "Conflict");
	if (overlapped(row, fleet)) return label("err", "File overlap");
	const behind = behindOf(row);
	return behind === null
		? fallback
		: label("warn", h`Behind ${span(behind.ref)}`);
};

const behindPhrase = (row: BoardRow): Html | null => {
	const behind = behindOf(row);
	return behind === null
		? null
		: h`${plural(behind.behind, "commit")} behind ${span(behind.ref)}`;
};

const clauses = (parts: readonly (Html | null)[]): Html[] =>
	parts.flatMap((p) => (p === null ? [] : [h` · ${p}`]));

const working = (row: BoardRow, ctx: Ctx): Line => {
	const step = strong(stepLabel(row, ctx.view) ?? row.name);
	const stage = stagePhrase(row);
	const stageClause = stage === null ? NOTHING : h` (${stage})`;
	const subs = clauses([dirtyPhrase(row.dirty), behindPhrase(row)]);
	return {
		text: h`${strong(row.name)} <span class="sub">· Working on </span>${step}<span class="sub">${stageClause}${subs}</span>`,
		right: health(row, ctx.view.board.fleet, label("ok", "Up to date")),
	};
};

const waitingHuman = (row: BoardRow, ctx: Ctx): Line => {
	const waiting = row.waiting_on;
	const at = waiting?.who === "human" ? waiting.asked_at : "";
	const ago = span(agoText(at, ctx.now));
	const step = stepLabel(row, ctx.view);
	const text =
		step === null
			? h`${strong(row.name)} <span class="sub">· Waiting on you: 1 question (asked ${ago})</span>`
			: h`${strong(row.name)} <span class="sub">· Waiting on you: 1 question on </span>${strong(step)}<span class="sub"> (asked ${ago})</span>`;
	return { text, right: label("warn", "Waiting on you") };
};

const leadText = (action: string | undefined, tail: Html): Line => {
	if (action === "approve")
		return {
			text: h`· Waiting for plan approval${tail}`,
			right: label("warn", "Needs approval"),
		};
	if (action === "re-approve")
		return {
			text: h`· Waiting for fresh plan approval${tail}`,
			right: label("warn", "Needs re-approval"),
		};
	if (action === "reconcile")
		return {
			text: h`· Paused${tail} until a state mismatch is fixed`,
			right: label("err", "Needs attention"),
		};
	return {
		text: h`· Ready for the next step${tail}`,
		right: label("review", "Ready for next step"),
	};
};

const waitingLead = (row: BoardRow, ctx: Ctx): Line => {
	const step = stepLabel(row, ctx.view);
	const tail = step === null ? NOTHING : h` on ${strong(step)}`;
	const { text, right } = leadText(row.next?.action, tail);
	return {
		text: h`${strong(row.name)} <span class="sub">${text}</span>`,
		right,
	};
};

const noStep = (row: BoardRow, ctx: Ctx, kind: Kind): Line => {
	const editing = kind === "no-step-editing";
	const first = (editing ? dirtyPhrase(row.dirty) : null) ?? h`clean`;
	const rest = clauses([behindPhrase(row)]);
	const fallback = editing
		? label("review", "Editing")
		: label("muted", "Idle");
	return {
		text: h`${strong(row.name)} <span class="sub">· No step of its own · ${first}${rest}</span>`,
		right: health(row, ctx.view.board.fleet, fallback),
	};
};

const fixed = (row: BoardRow, sub: string, right: Html): Line => ({
	text: h`${strong(row.name)} <span class="sub">· ${sub}</span>`,
	right,
});

const LINES: {
	readonly [K in Kind]: (row: BoardRow, ctx: Ctx) => Line;
} = {
	working,
	"waiting-human": waitingHuman,
	"waiting-lead": waitingLead,
	"no-step-editing": (row, ctx) => noStep(row, ctx, "no-step-editing"),
	"no-step-clean": (row, ctx) => noStep(row, ctx, "no-step-clean"),
	"base-idle": (row) => fixed(row, "Base branch, idle", label("muted", "Idle")),
	prunable: (row) =>
		fixed(
			row,
			"Missing on disk · safe to clean up",
			label("warn", "Needs cleanup"),
		),
	bare: (row) => fixed(row, "Bare repository", label("muted", "Bare")),
	unreadable: (row) =>
		fixed(row, "Checkout could not be read", label("err", "Unreadable")),
};

const lineOf = (row: BoardRow, kind: Kind, ctx: Ctx): Line =>
	LINES[kind](row, ctx);

const isRed = (row: BoardRow, kind: Kind, fleet: Fleet): boolean =>
	kind === "prunable" ||
	kind === "unreadable" ||
	conflicted(row) ||
	overlapped(row, fleet) ||
	row.next?.action === "reconcile";

const isAmber = (row: BoardRow, kind: Kind): boolean =>
	kind === "waiting-human" ||
	(kind === "waiting-lead" && APPROVALS.has(row.next?.action ?? "")) ||
	behindOf(row) !== null;

const dotOf = (row: BoardRow, kind: Kind, fleet: Fleet): Status => {
	if (isRed(row, kind, fleet)) return "blocked";
	if (isAmber(row, kind)) return "doing";
	if (kind === "waiting-lead" || kind === "no-step-editing") return "review";
	return kind === "working" ? "done" : "todo";
};

// ---- drawer ----------------------------------------------------------------------------

const BY = { branch: " (by branch)", "latest-change": " (fallback)" } as const;

const featurePair = (row: BoardRow): Html => {
	const by = row.current_by === null ? "" : BY[row.current_by];
	return pair("feature", h`${span(row.feature ?? "none")}${by}`, "mono");
};

const baseText = (behind: NonNullable<BoardRow["behind_base"]>): Html => {
	if (behind.status === "unknown") return h`unknown (${span(behind.reason)})`;
	return behind.behind === 0
		? h`up to date with ${span(behind.ref)}`
		: h`${span(behind.behind)} behind ${span(behind.ref)}`;
};

const rebaseText = (rebase: NonNullable<BoardRow["rebase"]>): Html =>
	rebase.status === "unknown"
		? h`rebase unknown (${span(rebase.reason)})`
		: h`rebase ${span(rebase.status)}`;

const basePair = (row: BoardRow): Html[] => {
	const { behind_base: behind, rebase } = row;
	const parts = [
		...(behind === null ? [] : [baseText(behind)]),
		...(rebase === null ? [] : [rebaseText(rebase)]),
	];
	return parts.length === 0 ? [] : [pair("base", joined(parts, " · "))];
};

const waitingPair = (row: BoardRow): Html[] => {
	const waiting = row.waiting_on;
	if (waiting === null || waiting.who === "unknown") return [];
	const why = waiting.who === "human" ? waiting.asked_at : waiting.reason;
	return [pair("waiting", h`${span(waiting.who)} · ${span(why)}`)];
};

const detailPairs = (row: BoardRow): Html[] => {
	const { next, rebase } = row;
	return [
		...waitingPair(row),
		...(next === null
			? []
			: [pair("next step", h`${span(next.action)} · ${span(next.reason)}`)]),
		...(rebase?.status === "blocked"
			? [pair("conflicts", joined(rebase.files.map(mono)), "err")]
			: []),
	];
};

const agentDrawer = (row: BoardRow): Html => {
	const ok = row.state === "ok";
	const pairs = [
		pair("branch", mono(row.name)),
		pair("commit", mono(row.head ?? "no commit")),
		...(ok ? [featurePair(row)] : [pair("state", span(row.state), "err")]),
		...(row.last_stage ? [pair("stage", mono(row.last_stage))] : []),
		...basePair(row),
		...detailPairs(row),
	];
	return h`<div class="agent-drawer"><dl class="drawer">${pairs}</dl>${commitsOf(row.commits)}</div>`;
};

// ---- order -----------------------------------------------------------------------------

const TIER: { readonly [K in Kind]: number } = {
	"waiting-human": 0,
	prunable: 1,
	unreadable: 1,
	"waiting-lead": 2,
	working: 3,
	"no-step-editing": 4,
	"no-step-clean": 5,
	"base-idle": 6,
	bare: 7,
};

const tierOf = (row: BoardRow, kind: Kind, fleet: Fleet): number => {
	const hazard =
		row.state === "ok" && (conflicted(row) || overlapped(row, fleet));
	return hazard && kind !== "waiting-human" ? 1 : TIER[kind];
};

const agentRow = (row: BoardRow, kind: Kind, ctx: Ctx): Html => {
	const { text, right } = lineOf(row, kind, ctx);
	const lead = dot(dotOf(row, kind, ctx.view.board.fleet));
	return itemRow(lead, text, right, agentDrawer(row));
};

export const agentsSection = (ctx: Ctx): Html => {
	const { worktrees, fleet } = ctx.view.board;
	const rows = worktrees
		.map((row, i) => {
			const kind = classifyRow(row);
			return { row, kind, i, tier: tierOf(row, kind, fleet) };
		})
		.sort((a, b) => a.tier - b.tier || a.i - b.i)
		.map(({ row, kind }) => agentRow(row, kind, ctx));
	return section(
		"What each agent is doing",
		plural(worktrees.length, "checkout"),
		h`${rows}`,
	);
};
