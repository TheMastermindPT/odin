// board-brief.ts — the short Brief on top of `odin board`'s page (copy spec section 2):
// exactly three sentences, one per question. Is anything waiting on me? What are the
// agents doing? How far along is the whole effort? Counts, never lists; at most one
// name per sentence. Its rail is amber while anything waits, green once every step of
// the map is finished, quiet otherwise.

import { classifyRow, type Kind, stepLabel } from "./board-copy.ts";
import {
	type Html,
	h,
	joined,
	NOTHING,
	plural,
	span,
	strong,
	verb,
} from "./board-html-parts.ts";
import type { BoardRow, FeaturesBoard, ListBoard } from "./board-read.ts";
import type { BoardView, Ctx } from "./board-view.ts";
import { ONE_WAITING, type Waiting } from "./board-waiting.ts";
import type { MapItem } from "./map-file.ts";
import { type FeatureView, isApproved } from "./status-artifacts.ts";

const waitingSentence = (waiting: Waiting): Html => {
	const [first, ...rest] = waiting.entries;
	if (first === undefined) return h`Nothing needs you right now.`;
	if (rest.length === 0) return strong(ONE_WAITING[first.kind]);
	return h`<strong><span>${waiting.entries.length}</span> things need you.</strong>`;
};

// ---- the agents ------------------------------------------------------------------------

type Group =
	| "working"
	| "pausedHuman"
	| "pausedLead"
	| "editing"
	| "idle"
	| "unreadable";

const GROUP_OF: { readonly [K in Kind]: Group | null } = {
	bare: null,
	prunable: "unreadable",
	unreadable: "unreadable",
	"waiting-human": "pausedHuman",
	"waiting-lead": "pausedLead",
	working: "working",
	"no-step-editing": "editing",
	"base-idle": "idle",
	"no-step-clean": "idle",
};

type Groups = { readonly [G in Group]: readonly BoardRow[] };

const groupsOf = (rows: readonly BoardRow[]): Groups => {
	const of = (group: Group) =>
		rows.filter((r) => GROUP_OF[classifyRow(r)] === group);
	return {
		working: of("working"),
		pausedHuman: of("pausedHuman"),
		pausedLead: of("pausedLead"),
		editing: of("editing"),
		idle: of("idle"),
		unreadable: of("unreadable"),
	};
};

const noneActive = (g: Groups): Html => {
	const [only, ...more] = g.editing;
	if (only !== undefined && more.length === 0)
		return h`No agent is on a tracked step, though ${strong(only.name)} has uncommitted edits.`;
	if (only !== undefined)
		return h`No agent is on a tracked step, though <span>${g.editing.length}</span> checkouts have uncommitted edits.`;
	if (g.unreadable.length > 0)
		return h`No agent is working right now, and ${plural(g.unreadable.length, "checkout")} cannot be read.`;
	return h`No agent is working right now.`;
};

/** The quiet tail naming the other checkouts of a one-agent sentence. */
const tailOf = (g: Groups): Html => {
	const idle = g.idle.length;
	const editing = g.editing.length;
	if (editing === 0 && idle === 0) return NOTHING;
	if (editing === 0)
		return idle === 1
			? h`; the other checkout is idle`
			: h`; the other <span>${idle}</span> checkouts are idle`;
	if (idle === 0)
		return h`; ${plural(editing, "other checkout")} ${verb(editing, "has", "have")} uncommitted edits`;
	return h`; ${plural(idle, "other checkout")} ${verb(idle, "is", "are")} idle`;
};

const oneActive = (agent: BoardRow, g: Groups, view: BoardView): Html => {
	const step = strong(stepLabel(agent, view) ?? agent.name);
	const tail = tailOf(g);
	const kind = classifyRow(agent);
	if (kind === "waiting-human")
		return h`One agent on ${step} is paused waiting on your answer${tail}.`;
	if (kind === "waiting-lead")
		return h`One agent on ${step} is waiting for review or handoff${tail}.`;
	return h`One agent is working on ${step}${tail}.`;
};

const manyActive = (g: Groups, active: number): Html => {
	const working = g.working.length;
	const human = g.pausedHuman.length;
	const lead = g.pausedLead.length;
	const agents = h`${plural(working, "agent")} ${verb(working, "is", "are")} working`;
	if (working > 0 && human > 0)
		return h`${agents} and <span>${human}</span> ${verb(human, "is", "are")} waiting on you.`;
	if (working > 0 && lead > 0)
		return h`${agents} and <span>${lead}</span> ${verb(lead, "is", "are")} waiting for review or handoff.`;
	if (working === active)
		return h`<span>${working}</span> agents are working right now.`;
	if (human === active)
		return h`<span>${human}</span> agents are paused waiting on your answer.`;
	return h`<span>${active}</span> agents are active across your checkouts.`;
};

const agentsSentence = (view: BoardView): Html => {
	const g = groupsOf(view.board.worktrees);
	const active = [...g.pausedHuman, ...g.working, ...g.pausedLead];
	const [first] = active;
	if (first === undefined) return noneActive(g);
	return active.length === 1
		? oneActive(first, g, view)
		: manyActive(g, active.length);
};

// ---- the progress ----------------------------------------------------------------------

const doneOf = (items: readonly MapItem[]): number =>
	items.filter((i) => i.status === "done").length;

const mapSentence = (items: readonly MapItem[]): Html => {
	const total = items.length;
	const done = doneOf(items);
	const left = total - done;
	if (total === 0) return h`This effort map has no steps yet.`;
	if (left === 0) return h`All ${strong(plural(total, "step"))} are finished.`;
	if (done === 0)
		return h`<strong><span>0</span> of ${plural(total, "step")}</strong> finished so far.`;
	return h`You're <strong><span>${done}</span> of <span>${total}</span> steps</strong> in, with <span>${left}</span> left.`;
};

/** The features' slices and how many are approved. */
export const sliceCounts = (features: readonly FeatureView[]) => {
	const slices = features.flatMap((f) => f.slices);
	const approved = slices.filter((s) => isApproved(s.approval)).length;
	return { total: slices.length, approved };
};

const featuresSentence = (board: FeaturesBoard): Html => {
	const { features } = board;
	if ("status" in features) return h`Feature plans could not be read.`;
	if (features.length === 0)
		return h`No features are tracked in this repo yet.`;
	const across = plural(features.length, "feature");
	const { total, approved } = sliceCounts(features);
	if (total === 0) return h`${across} tracked, with no steps written yet.`;
	if (approved === total)
		return h`All ${strong(plural(total, "step"))} across ${across} are approved.`;
	return h`<strong><span>${approved}</span> of ${plural(total, "step")}</strong> approved across ${across}.`;
};

const listSentence = (board: ListBoard): Html => {
	const shown = board.maps.slice(0, 3).map((m) => span(m.effort));
	const extra = board.maps.length - 3;
	const more = extra > 0 ? h`, and <span>${extra}</span> more` : NOTHING;
	return h`Pick a map to see progress: ${joined(shown)}${more}.`;
};

const progressSentence = (view: BoardView): Html => {
	switch (view.mode) {
		case "map":
			return mapSentence(view.board.items);
		case "features":
			return featuresSentence(view.board);
		case "map-list":
			return listSentence(view.board);
	}
};

const railOf = (view: BoardView, waiting: Waiting): string => {
	if (waiting.entries.length > 0) return "brief";
	const items = view.mode === "map" ? view.board.items : [];
	return items.length > 0 && doneOf(items) === items.length
		? "brief is-done"
		: "brief is-calm";
};

/** The Brief: three sentences in one paragraph. */
export const briefOf = (ctx: Ctx, waiting: Waiting): Html =>
	h`<p class="${railOf(ctx.view, waiting)}">
${waitingSentence(waiting)}
${agentsSentence(ctx.view)}
${progressSentence(ctx.view)}
</p>`;
