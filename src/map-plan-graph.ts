// map-plan-graph.ts — what can run in parallel on one valid effort map (map-file.ts), for
// `odin map plan` (map-plan.ts). Pure: the map in, the plan out.
//
// An epic whose `depends_on` names slices or tasks is a container of those items: a
// dependency on it means a dependency on each of its items, its own dependencies on
// other epics hold for each of its items, and it never shows in the plan itself. An
// epic with no items is a placeholder and is planned like any item.
//
//   start_now   open items (not done) whose dependencies are all done and that are not
//               in doing, review or blocked, in map order;
//   blocked     the open items waiting on something outside the map: blocked
//               themselves or in a blocked container (still in waves, since they
//               hold back what depends on them);
//   waves       the open items by layer: wave n can start once every earlier wave is
//               done (the longest line of open dependencies under each item);
//   width       the largest wave; chain: the longest line of open items, first to last;
//   holds_back  the open item the most open items wait on, directly or not (null
//               when none waits on any);
//   implied     a dependency already reached through another dependency of the item;
//   unsure      a reason in `needs` that starts with "unsure:" (any case).
//
// Membership can close a loop the map check cannot see (an item of an epic that the
// epic's own dependency waits on): planOf throws a PlanCycle naming it.

import type { EffortMap, MapItem } from "./map-file.ts";
import { isDependency } from "./map-needs.ts";

export type Plan = {
	readonly start_now: readonly string[];
	readonly blocked: readonly string[];
	readonly waves: readonly (readonly string[])[];
	readonly width: number;
	readonly chain: readonly string[];
	readonly holds_back: { readonly id: string; readonly waiting: number } | null;
	readonly implied: readonly {
		readonly item: string;
		readonly dep: string;
		readonly via: string;
	}[];
	readonly unsure: readonly {
		readonly item: string;
		readonly dep: string;
		readonly reason: string;
	}[];
};

/** A loop that only epic membership makes; its message names it. */
export class PlanCycle extends Error {
	override name = "PlanCycle";
}

type ById = ReadonlyMap<string, MapItem>;

const membersOf = (item: MapItem, byId: ById): string[] =>
	item.kind === "epic"
		? item.depends_on.filter((id) => byId.get(id)?.kind !== "epic")
		: [];

const isContainer = (item: MapItem, byId: ById): boolean =>
	membersOf(item, byId).length > 0;

/** The items a dependency on `id` waits for: a container's items, else `id`. */
const expand = (id: string, byId: ById): string[] => {
	const item = byId.get(id);
	if (item === undefined || !isContainer(item, byId)) return [id];
	return membersOf(item, byId).flatMap((m) => expand(m, byId));
};

type Parents = ReadonlyMap<string, readonly MapItem[]>;

/** The containers each item belongs to. */
const parentsOf = (items: readonly MapItem[], byId: ById): Parents => {
	const parents = new Map<string, MapItem[]>();
	for (const epic of items)
		for (const id of membersOf(epic, byId))
			parents.set(id, [...(parents.get(id) ?? []), epic]);
	return parents;
};

/** What each planned item waits for: its own dependencies and those of its
    containers, containers expanded to their items. */
const waitsOf = (planned: readonly MapItem[], parents: Parents, byId: ById) => {
	// An item in two containers, one waiting on the other, already belongs to the
	// one waited on: it skips that epic, so it neither waits on itself nor on its
	// fellow items there.
	const holds = (epicId: string, itemId: string): boolean => {
		const epic = byId.get(epicId);
		return epic !== undefined && membersOf(epic, byId).includes(itemId);
	};
	const waitsFor = (item: MapItem): string[] => {
		const inherited = (parents.get(item.id) ?? []).flatMap((epic) =>
			epic.depends_on.filter(
				(id) => byId.get(id)?.kind === "epic" && !holds(id, item.id),
			),
		);
		const ids = [...item.depends_on, ...inherited].flatMap((id) =>
			expand(id, byId),
		);
		return [...new Set(ids)];
	};
	return new Map(planned.map((item) => [item.id, waitsFor(item)]));
};

/** The open planned items in map order, the open items each waits for (in map
    order), and the open items that are blocked, or in a blocked container. */
type OpenGraph = {
	readonly open: readonly string[];
	readonly deps: ReadonlyMap<string, readonly string[]>;
	readonly blocked: readonly string[];
};

// Only open items are looked at: a blocked epic whose items are all done blocks
// nothing, and does not hold back what depends on it (left as is on purpose).
const isBlocked = (item: MapItem, parents: Parents): boolean =>
	[item, ...(parents.get(item.id) ?? [])].some((i) => i.status === "blocked");

const openGraphOf = (map: EffortMap): OpenGraph => {
	const byId: ById = new Map(map.items.map((i) => [i.id, i]));
	const parents = parentsOf(map.items, byId);
	const planned = map.items.filter((i) => !isContainer(i, byId));
	const openItems = planned.filter((i) => i.status !== "done");
	const open = openItems.map((i) => i.id);
	const blocked = openItems
		.filter((i) => isBlocked(i, parents))
		.map((i) => i.id);
	const isOpen = new Set(open);
	const order = new Map(open.map((id, at) => [id, at]));
	const waits = waitsOf(planned, parents, byId);
	const deps = new Map(
		open.map((id) => [
			id,
			(waits.get(id) ?? [])
				.filter((d) => isOpen.has(d))
				.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)),
		]),
	);
	return { open, deps, blocked };
};

/** The layer of each open item: 0 with no open dependency, else one past the deepest. */
const levelsOf = ({ open, deps }: OpenGraph): Map<string, number> => {
	const levels = new Map<string, number>();
	const visit = (id: string, path: readonly string[]): number => {
		const known = levels.get(id);
		if (known !== undefined) return known;
		if (path.includes(id))
			throw new PlanCycle(
				`dependency cycle through epic membership: ${[...path.slice(path.indexOf(id)), id].join(" -> ")}`,
			);
		const below = (deps.get(id) ?? []).map((d) => visit(d, [...path, id]));
		const level = below.length === 0 ? 0 : 1 + Math.max(...below);
		levels.set(id, level);
		return level;
	};
	for (const id of open) visit(id, []);
	return levels;
};

const wavesOf = (open: readonly string[], levels: Map<string, number>) => {
	const waves: string[][] = [];
	for (const id of open) {
		const level = levels.get(id) ?? 0;
		while (waves.length <= level) waves.push([]);
		waves[level]?.push(id);
	}
	return waves;
};

/** The longest line of open items, ending at the first deepest item in map order. */
const chainOf = (graph: OpenGraph, levels: Map<string, number>): string[] => {
	const deepest = (ids: readonly string[]): string | undefined =>
		ids.reduce<string | undefined>(
			(best, id) =>
				best === undefined || (levels.get(id) ?? 0) > (levels.get(best) ?? 0)
					? id
					: best,
			undefined,
		);
	const chain: string[] = [];
	for (let at = deepest(graph.open); at !== undefined; ) {
		chain.unshift(at);
		at = deepest(graph.deps.get(at) ?? []);
	}
	return chain;
};

/** Every item reachable from `start` along `next`, `start` left out. */
const reach = (
	start: string,
	next: (id: string) => readonly string[],
): Set<string> => {
	const seen = new Set<string>();
	const todo = [...next(start)];
	for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
		if (seen.has(id)) continue;
		seen.add(id);
		todo.push(...next(id));
	}
	return seen;
};

const holdsBackOf = ({ open, deps }: OpenGraph): Plan["holds_back"] => {
	const dependents = new Map<string, string[]>();
	for (const id of open)
		for (const d of deps.get(id) ?? [])
			dependents.set(d, [...(dependents.get(d) ?? []), id]);
	let best: Plan["holds_back"] = null;
	for (const id of open) {
		const waiting = reach(id, (x) => dependents.get(x) ?? []).size;
		if (waiting > (best?.waiting ?? 0)) best = { id, waiting };
	}
	return best;
};

const impliedOf = (map: EffortMap): Plan["implied"] => {
	const byId: ById = new Map(map.items.map((i) => [i.id, i]));
	const next = (id: string) => byId.get(id)?.depends_on ?? [];
	return map.items.flatMap((item) => {
		const edges = item.depends_on.filter((d) =>
			isDependency(item, byId.get(d)),
		);
		return edges.flatMap((dep) => {
			const via = edges.find((v) => v !== dep && reach(v, next).has(dep));
			return via === undefined ? [] : [{ item: item.id, dep, via }];
		});
	});
};

const UNSURE = /^\s*unsure:/i;

const unsureOf = (map: EffortMap): Plan["unsure"] =>
	map.items.flatMap((item) =>
		Object.entries(item.needs ?? {})
			.filter(([, reason]) => UNSURE.test(reason))
			.map(([dep, reason]) => ({ item: item.id, dep, reason })),
	);

/** The statuses of an item someone already works on. */
const BUSY: ReadonlySet<string> = new Set(["doing", "review"]);

/** The items someone already works on, each holding a place of `run.max_features`. A
    container holds none of its own, its items do; an epic with no items is work itself. */
export const underWay = (items: readonly MapItem[]): MapItem[] => {
	const byId: ById = new Map(items.map((i) => [i.id, i]));
	return items.filter((i) => BUSY.has(i.status) && !isContainer(i, byId));
};

/** The plan of a valid map; throws a PlanCycle when membership closes a loop. */
export const planOf = (map: EffortMap): Plan => {
	const graph = openGraphOf(map);
	const levels = levelsOf(graph);
	const waves = wavesOf(graph.open, levels);
	const status = new Map(map.items.map((i) => [i.id, i.status]));
	const blocked = new Set(graph.blocked);
	return {
		start_now: (waves[0] ?? []).filter(
			(id) => !blocked.has(id) && !BUSY.has(status.get(id) ?? ""),
		),
		blocked: graph.blocked,
		waves,
		width: Math.max(0, ...waves.map((w) => w.length)),
		chain: chainOf(graph, levels),
		holds_back: holdsBackOf(graph),
		implied: impliedOf(map),
		unsure: unsureOf(map),
	};
};
