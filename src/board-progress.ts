// board-progress.ts — "How far along is the whole effort?" on `odin board`'s page (copy
// spec section 6.1): the map's count and bar over every item, then the steps Left and a
// collapsed Finished steps. An item already listed under Waiting on you is never listed
// again: Left and Finished leave it out and say how many are above, so the counts
// always add up.

import {
	CHEV,
	drawer,
	type Html,
	h,
	itemRow,
	joined,
	label,
	NOTHING,
	pair,
	plural,
	RING,
	type Status,
	section,
	span,
	strong,
	type Tone,
} from "./board-html-parts.ts";
import {
	dependsPair,
	idPair,
	issuePair,
	ownerPair,
	planPair,
	statusPair,
} from "./board-items.ts";
import { type MapBoard, nameIn } from "./board-read.ts";
import type { Waiting } from "./board-waiting.ts";
import type { MapItem } from "./map-file.ts";

const BAR_ORDER: readonly Status[] = [
	"done",
	"review",
	"doing",
	"blocked",
	"todo",
];

/** A 4px bar of `parts` (count and colour) over `total`. */
export const barOf = (
	parts: readonly (readonly [number, string])[],
	total: number,
): Html => {
	const spans = parts.flatMap(([n, fill]) => {
		if (n === 0 || total === 0) return [];
		const width = ((n / total) * 100).toFixed(1);
		return [h`<span style="width:${width}%;background:${fill}"></span>`];
	});
	return h`<div class="bar" aria-hidden="true">${spans}</div>`;
};

const countOf = (items: readonly MapItem[], status: Status): number =>
	items.filter((i) => i.status === status).length;

const BREAKDOWN: readonly (readonly [Status, string])[] = [
	["doing", "in progress"],
	["review", "ready for review"],
	["blocked", "blocked"],
	["todo", "not started"],
];

const breakdownOf = (items: readonly MapItem[], left: number): Html => {
	if (left === 0) return h`Every step is finished`;
	const parts = BREAKDOWN.flatMap(([status, words]) => {
		const n = countOf(items, status);
		return n === 0 ? [] : [h`<span>${n}</span> ${words}`];
	});
	return joined(parts, " · ");
};

const progressBlock = (items: readonly MapItem[], left: number): Html => {
	const done = countOf(items, "done");
	const bar = barOf(
		BAR_ORDER.map((s) => [
			countOf(items, s),
			s === "todo" ? "transparent" : `var(--odin-${s})`,
		]),
		items.length,
	);
	const steps = items.length === 1 ? "step" : "steps";
	return h`<div class="progress-wrap"><div class="progress-copy"><strong><span>${done}</span> of <span>${items.length}</span> ${steps} finished</strong>
<span class="sub">${breakdownOf(items, left)}</span></div>${bar}</div>`;
};

const RIGHT: { readonly [S in Status]: readonly [Tone, string] } = {
	doing: ["warn", "In progress"],
	review: ["review", "Ready for review"],
	blocked: ["err", "Blocked"],
	todo: ["muted", "Not started"],
	done: ["muted", "Finished"],
};

/** The worktrees whose branch already works on a todo item (worktree drift). */
const activeOn = (item: MapItem, board: MapBoard): string[] => [
	...new Set(
		board.drift.flatMap((d) =>
			d.item === item.id && "worktree" in d
				? [nameIn(board.worktrees, d.worktree)]
				: [],
		),
	),
];

const activePairs = (item: MapItem, board: MapBoard): Html[] =>
	board.drift.flatMap((d) =>
		d.item === item.id && "worktree" in d
			? [
					pair(
						"active branch",
						h`${span(nameIn(board.worktrees, d.worktree))} (feature ${span(d.feature)})`,
						"mono",
					),
				]
			: [],
	);

const stepDrawer = (item: MapItem, board: MapBoard): Html =>
	drawer([
		idPair(item),
		statusPair(item),
		...ownerPair(item),
		...planPair(item.ref),
		...dependsPair(item, board.items),
		...issuePair(item, board, true),
		...activePairs(item, board),
	]);

const titleOf = (item: MapItem, board: MapBoard): Html => {
	if (item.status !== "todo") return strong(item.title);
	const names = activeOn(item, board);
	if (names.length === 0) return h`${item.title}`;
	return h`${item.title} <span class="sub">· work already active on ${joined(names.map(span))}</span>`;
};

const stepRow = (item: MapItem, board: MapBoard): Html => {
	const [tone, words] = RIGHT[item.status];
	const title =
		item.status === "done" ? h`${item.title}` : titleOf(item, board);
	return itemRow(
		RING[item.status],
		title,
		label(tone, words),
		stepDrawer(item, board),
	);
};

const LEFT_ORDER: readonly Status[] = ["doing", "review", "blocked", "todo"];

const leftOf = (board: MapBoard, waiting: Waiting): Html => {
	const all = board.items.filter((i) => i.status !== "done");
	if (all.length === 0) return NOTHING;
	const shown = LEFT_ORDER.flatMap((s) =>
		all.filter((i) => i.status === s && !waiting.itemIds.has(i.id)),
	);
	const above = all.length - shown.length;
	if (shown.length === 0)
		return h`<p class="calm-line">Every remaining step is listed under Waiting on you above.</p>`;
	const note =
		above > 0
			? h`<span><span>${above}</span> more listed under Waiting on you</span>`
			: NOTHING;
	return h`<div class="sub-bar"><span class="sub-bar-label">Left (${span(shown.length)})</span>
${note}</div>${shown.map((i) => stepRow(i, board))}`;
};

const finishedOf = (board: MapBoard, waiting: Waiting): Html => {
	const all = board.items.filter((i) => i.status === "done");
	const shown = all.filter((i) => !waiting.itemIds.has(i.id));
	if (shown.length === 0) return NOTHING;
	const above = all.length - shown.length;
	const hint =
		above > 0
			? h`<span>${above}</span> more ${above === 1 ? "needs" : "need"} approval above · Click to show`
			: h`Click to show`;
	return h`<details class="done-group"><summary><span class="group-left">${CHEV}<span>Finished steps (${span(shown.length)})</span></span>
<span class="head-hint">${hint}</span></summary>${shown.map((i) => stepRow(i, board))}</details>`;
};

export const mapProgressSection = (board: MapBoard, waiting: Waiting): Html => {
	const { items } = board;
	const left = items.length - countOf(items, "done");
	const meta = left === 0 ? h`All finished` : h`${plural(left, "step")} left`;
	return section(
		"Effort progress",
		meta,
		h`${progressBlock(items, left)}
${leftOf(board, waiting)}
${finishedOf(board, waiting)}`,
	);
};
