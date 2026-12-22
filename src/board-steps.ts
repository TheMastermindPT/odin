// board-steps.ts — the map's steps on `odin board`'s page, in the order board-plan.ts
// gives them: Now (a card each: its status in words, what it waits for, how many steps
// hang on it when it waits for none), Next (with "After <title>"), Later and Finished
// (every name in sight). Wherever a step stands, what waits for the developer in it and
// every problem that touches it is said there. A step's state is the map's word, and for
// one it calls not started, where its work is open; never that someone is working.

import { pieceOfItem, pieceOfRow } from "./board-copy.ts";
import {
	dot,
	type Html,
	h,
	idOf,
	listed,
	moon,
	NOTHING,
	named,
	plural,
	section,
} from "./board-html-parts.ts";
import { heldBy, openDeps, type Plan, planOf } from "./board-plan.ts";
import type { BoardRow } from "./board-read.ts";
import type { MapView } from "./board-view.ts";
import { shortOf, type Waiting } from "./board-waiting.ts";
import { type Telling, warningsFor } from "./board-warnings.ts";
import type { MapItem } from "./map-file.ts";

/** What the sections are made from: the map, what waits, and what the cards say
    beside it: every problem, and the built steps whose checks are missing. */
export type Facts = {
	readonly waiting: readonly Waiting[];
	readonly tellings: readonly Telling[];
};

// ---- open work -----------------------------------------------------------------------

/** Files edited or new in this worktree. */
const openFiles = ({ dirty }: BoardRow): number =>
	dirty === null ? 0 : dirty.changed + dirty.untracked;

/** Something is open in this worktree: a commit of its own, an open file, a handoff to
    take up, an open question or a recorded stage. */
const hasWork = (row: BoardRow): boolean =>
	[
		(row.commits ?? []).length > 0,
		openFiles(row) > 0,
		row.next?.action === "handoff",
		row.waiting_on?.who === "human",
		row.last_stage !== null,
	].includes(true);

/** The worktrees with open work whose branch owns a feature, and the piece it is on. */
const openWork = (view: MapView) =>
	view.board.worktrees.filter(hasWork).flatMap((row) => {
		const piece = pieceOfRow(view, row);
		return piece === null ? [] : [{ piece, copy: row.name }];
	});

/** The map's order; a step it calls `todo` is started when its own branch has work. */
export const planOfBoard = (view: MapView): Plan => {
	const ids = openWork(view).flatMap(({ piece }) => piece.item?.id ?? []);
	return planOf(view.board.items, new Set(ids));
};

// ---- what is said of any step ----------------------------------------------------------

/** What waits for the developer in `item`. */
const askOf = (item: MapItem, { waiting }: Facts): Html => {
	const { key } = pieceOfItem(item);
	const mine = waiting.find((w) => w.piece.key === key);
	return mine === undefined ? NOTHING : h`<p class="ask">${shortOf(mine)}</p>`;
};

/** Every problem that touches `item`. */
const notesOf = (item: MapItem, { tellings }: Facts): Html => {
	const said = warningsFor(tellings, pieceOfItem(item).key);
	return h`${said.map((w) => h`<p class="note">${w}</p>`)}`;
};

// ---- cards ---------------------------------------------------------------------------

/** How much of its small moon is lit; the words beside it say the same. */
const LIT: { readonly [S in MapItem["status"]]: number } = {
	todo: 0.25,
	blocked: 0.25,
	doing: 0.5,
	review: 0.75,
	done: 1,
};

const STATE: { readonly [S in MapItem["status"]]: string } = {
	todo: "Not started.",
	blocked: "Blocked.",
	doing: "Started.",
	review: "Ready for review.",
	done: "Finished.",
};

const depNames = (item: MapItem, items: readonly MapItem[]): Html[] =>
	openDeps(item, items).map((d) => named(d.title));

const wordOf = (item: MapItem, view: MapView): Html => {
	if (item.status !== "todo") return h`${STATE[item.status]}`;
	const copies = openWork(view)
		.filter(({ piece }) => piece.item?.id === item.id)
		.map(({ copy }) => named(copy));
	return h`Work is open in ${listed(copies)}, but the map still says not started.`;
};

const stateOf = (item: MapItem, view: MapView, isWaiting: boolean): Html => {
	const deps = depNames(item, view.board.items);
	const state = wordOf(item, view);
	if (deps.length > 0) return h`${state} It waits for ${listed(deps)}.`;
	return item.status === "blocked" && !isWaiting
		? h`${state} The map does not say what it waits for.`
		: state;
};

/** From how many on the steps that hang on one are worth a line. */
const MANY = 3;

/** How many steps hang on `item`; a step that waits itself only says for what. */
const heldLine = (item: MapItem, items: readonly MapItem[]): Html => {
	const isHeld = item.status === "blocked" || openDeps(item, items).length > 0;
	const held = heldBy(item.id, items);
	const left = items.filter((i) => i.status !== "done").length;
	return isHeld || held < MANY
		? NOTHING
		: h`<p><span>${held}</span> of the <span>${left}</span> steps left wait for this one.</p>`;
};

const cardOf = (item: MapItem, view: MapView, facts: Facts): Html => {
	const asks = askOf(item, facts);
	return h`<li class="paper">${moon(LIT[item.status])}<div>${idOf(item.id)}<h3>${named(item.title)}</h3>
${asks}<p>${stateOf(item, view, asks !== NOTHING)}</p>
${heldLine(item, view.board.items)}${notesOf(item, facts)}</div></li>
`;
};

/** Open work on a feature that is no step of the map. */
const strayLine = (view: MapView): Html => {
	const stray = openWork(view).filter(({ piece }) => piece.item === null);
	const names = new Map(stray.map(({ piece }) => [piece.key, piece.name]));
	return names.size === 0
		? NOTHING
		: h`<p class="note">Work is open on ${listed([...names.values()].map(named))}, which is not on this map.</p>
`;
};

const nowSection = (plan: Plan, view: MapView, facts: Facts): Html => {
	// The steps that wait for the developer first, each part in map order.
	const isAsked = (i: MapItem) => askOf(i, facts) !== NOTHING;
	const cards = [
		...plan.now.filter(isAsked),
		...plan.now.filter((i) => !isAsked(i)),
	];
	const list =
		cards.length === 0
			? h`<p class="calm">The map calls no step started.</p>
`
			: h`<ul class="now">
${cards.map((i) => cardOf(i, view, facts))}</ul>
`;
	return section("Now", NOTHING, h`${list}${strayLine(view)}`);
};

// ---- rows ----------------------------------------------------------------------------

const whenOf = (deps: readonly Html[], isAsked: boolean): Html => {
	if (deps.length > 0) return h`<p>After ${listed(deps)}</p>`;
	return isAsked ? NOTHING : h`<p>Can start now</p>`;
};

const nextRow = (item: MapItem, view: MapView, facts: Facts): Html => {
	const asks = askOf(item, facts);
	const when = whenOf(depNames(item, view.board.items), asks !== NOTHING);
	return h`<li>${dot(false)}<div><b>${named(item.title)}</b> ${idOf(item.id)}${asks}${when}${notesOf(item, facts)}</div></li>
`;
};

const rowOf = (item: MapItem, facts: Facts): Html =>
	h`<li>${dot(item.status === "done")}<div>${named(item.title)} ${idOf(item.id)}${askOf(item, facts)}${notesOf(item, facts)}</div></li>
`;

const some = (
	items: readonly MapItem[],
	title: string,
	words: string,
	list: Html,
): Html =>
	items.length === 0
		? NOTHING
		: section(title, h`${plural(items.length, "step")}${words}`, list);

/** Now, Next, Later and Finished; only Finished once every step is. */
export const stepSections = (view: MapView, plan: Plan, facts: Facts): Html => {
	const { next, later, finished } = plan;
	const isOver = finished.length === view.board.items.length;
	return h`${isOver ? NOTHING : nowSection(plan, view, facts)}${some(
		next,
		"Next",
		", not started",
		h`<ul class="next">
${next.map((i) => nextRow(i, view, facts))}</ul>`,
	)}${some(
		later,
		"Later",
		", not started, in map order",
		h`<ul class="rows">
${later.map((i) => rowOf(i, facts))}</ul>`,
	)}${some(
		finished,
		"Finished",
		"",
		h`<ul class="rows">
${finished.map((i) => rowOf(i, facts))}</ul>`,
	)}`;
};
