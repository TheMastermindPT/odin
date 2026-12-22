// board-plan.ts — the order `odin board`'s page shows a map in, worked out from the map's
// own statuses and dependencies alone:
//   now       every started, reviewed or blocked step, and a step the map still calls
//             `todo` while its own branch has work (`begun`);
//   next      at most six steps whose open dependencies are all in `now`, then, while
//             there is room, those whose open dependencies are in `now` or `next`;
//   later     every other step, in map order;
//   finished  every `done` step, in map order.

import type { MapItem } from "./map-file.ts";

const NEXT_LIMIT = 6;

export type Plan = {
	readonly now: readonly MapItem[];
	readonly next: readonly MapItem[];
	readonly later: readonly MapItem[];
	readonly finished: readonly MapItem[];
};

/** The dependencies of `item` that are not finished; an id the map lacks counts as open. */
export const openDeps = (
	item: MapItem,
	items: readonly MapItem[],
): readonly { readonly id: string; readonly title: string }[] =>
	item.depends_on.flatMap((id) => {
		const dep = items.find((i) => i.id === id);
		if (dep === undefined) return [{ id, title: id }];
		return dep.status === "done" ? [] : [dep];
	});

/** The steps of `waiting` that only wait for steps in `ready`. */
const followers = (
	waiting: readonly MapItem[],
	ready: ReadonlySet<string>,
	items: readonly MapItem[],
): MapItem[] =>
	waiting.filter((i) => openDeps(i, items).every((d) => ready.has(d.id)));

const nextOf = (
	now: readonly MapItem[],
	todo: readonly MapItem[],
	items: readonly MapItem[],
): MapItem[] => {
	const next: MapItem[] = [];
	while (next.length < NEXT_LIMIT) {
		const ready = new Set([...now, ...next].map((i) => i.id));
		const waiting = todo.filter((i) => !next.includes(i));
		const found = followers(waiting, ready, items);
		if (found.length === 0) break;
		next.push(...found.slice(0, NEXT_LIMIT - next.length));
	}
	return next;
};

/** The order of `items`; `begun` names the steps whose own branch has work. */
export const planOf = (
	items: readonly MapItem[],
	begun: ReadonlySet<string>,
): Plan => {
	const isTodo = (i: MapItem) => i.status === "todo" && !begun.has(i.id);
	const todo = items.filter(isTodo);
	const now = items.filter((i) => i.status !== "done" && !isTodo(i));
	const next = nextOf(now, todo, items);
	return {
		now,
		next,
		later: todo.filter((i) => !next.includes(i)),
		finished: items.filter((i) => i.status === "done"),
	};
};

/** How many unfinished steps cannot go on before `id` is finished, directly or through
    other unfinished steps. */
export const heldBy = (id: string, items: readonly MapItem[]): number => {
	const open = items.filter((i) => i.status !== "done");
	const held = new Set([id]);
	for (const at of held)
		for (const i of open) if (i.depends_on.includes(at)) held.add(i.id);
	return held.size - 1;
};
