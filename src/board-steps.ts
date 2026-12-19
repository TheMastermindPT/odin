// board-steps.ts — the map's steps on `odin board`'s page, in the order board-plan.ts
// gives them: Now (a card each: its status in words, what it waits for, how many steps
// hang on it when it waits for none, every problem that touches it), Next (with "After <title>"), Later and
// Finished (every name in sight). A step's state is the map's word and nothing more:
// no card says that someone is working.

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
import type { BoardRow, MapBoard } from "./board-read.ts";
import { shortOf, type Waiting } from "./board-waiting.ts";
import { type Warning, warningsFor } from "./board-warnings.ts";
import type { MapItem } from "./map-file.ts";

/** What the sections are made from: the map, what waits and what is wrong. */
export type Facts = {
	readonly waiting: readonly Waiting[];
	readonly warnings: readonly Warning[];
};

/** Its own commits, a handoff to take up, or an open question. */
const hasWork = ({ commits, next, waiting_on: waiting }: BoardRow): boolean =>
	(commits ?? []).length > 0 ||
	next?.action === "handoff" ||
	waiting?.who === "human";

/** The steps the map calls `todo` although their own branch has work. */
const begunIn = (board: MapBoard): Set<string> => {
	const view = { mode: "map", board } as const;
	const ids = board.worktrees.flatMap((row) => {
		const item = hasWork(row) ? pieceOfRow(view, row)?.item : null;
		return item?.status === "todo" ? [item.id] : [];
	});
	return new Set(ids);
};

export const planOfBoard = (board: MapBoard): Plan =>
	planOf(board.items, begunIn(board));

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
	todo: "Work has begun, but the map still says not started.",
	blocked: "Blocked.",
	doing: "Started.",
	review: "Ready for review.",
	done: "Finished.",
};

const depNames = (item: MapItem, items: readonly MapItem[]): Html[] =>
	openDeps(item, items).map((d) => named(d.title));

const stateOf = (
	item: MapItem,
	items: readonly MapItem[],
	isWaiting: boolean,
): Html => {
	const deps = depNames(item, items);
	const state = STATE[item.status];
	if (deps.length > 0) return h`${state} It waits for ${listed(deps)}.`;
	return item.status === "blocked" && !isWaiting
		? h`${state} The map does not say what it waits for.`
		: h`${state}`;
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

const cardOf = (item: MapItem, board: MapBoard, facts: Facts): Html => {
	const { key } = pieceOfItem(item);
	const mine = facts.waiting.find((w) => w.piece.key === key);
	const asks =
		mine === undefined ? NOTHING : h`<p class="ask">${shortOf(mine)}</p>`;
	const wrong = warningsFor(facts.warnings, key);
	return h`<li class="paper">${moon(LIT[item.status])}<div>${idOf(item.id)}<h3>${named(item.title)}</h3>
${asks}<p>${stateOf(item, board.items, mine !== undefined)}</p>
${heldLine(item, board.items)}${wrong.map((w) => h`<p class="note">${w}</p>`)}</div></li>
`;
};

const nowSection = (plan: Plan, board: MapBoard, facts: Facts): Html => {
	// The steps that wait for the developer first, each part in map order.
	const keys = new Set(facts.waiting.map((w) => w.piece.key));
	const isAsked = (i: MapItem) => keys.has(pieceOfItem(i).key);
	const cards = [
		...plan.now.filter(isAsked),
		...plan.now.filter((i) => !isAsked(i)),
	];
	return cards.length === 0
		? section("Now", NOTHING, h`<p class="calm">No step is started.</p>\n`)
		: section(
				"Now",
				NOTHING,
				h`<ul class="now">
${cards.map((i) => cardOf(i, board, facts))}</ul>`,
			);
};

// ---- rows ----------------------------------------------------------------------------

const nextRow = (item: MapItem, items: readonly MapItem[]): Html => {
	const deps = depNames(item, items);
	const when = deps.length === 0 ? h`Can start now` : h`After ${listed(deps)}`;
	return h`<li>${dot(false)}<div><b>${named(item.title)}</b> ${idOf(item.id)}<p>${when}</p></div></li>
`;
};

const rowOf = (item: MapItem, facts: Facts): Html => {
	const wrong = warningsFor(facts.warnings, pieceOfItem(item).key);
	return h`<li>${dot(item.status === "done")}<div>${named(item.title)} ${idOf(item.id)}${wrong.map((w) => h`<p class="note">${w}</p>`)}</div></li>
`;
};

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
export const stepSections = (
	board: MapBoard,
	plan: Plan,
	facts: Facts,
): Html => {
	const { items } = board;
	const isOver = plan.finished.length === items.length;
	const { next, later, finished } = plan;
	return h`${isOver ? NOTHING : nowSection(plan, board, facts)}${some(
		next,
		"Next",
		", not started",
		h`<ul class="next">
${next.map((i) => nextRow(i, items))}</ul>`,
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
