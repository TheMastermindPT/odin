// overlap-map.ts: whether one feature needs the other in an effort map (docs/maps/ of the
// main checkout, map-read.ts), directly or through other items. An item belongs to a
// feature when
//   its `ref` lies in the feature's folder (`.odin/artifacts/features/<slug>/`), as on
//   the board (board-copy.ts), or
//   its id is the feature's name, or the last part of the feature's branch
//   (`feat/a-06` for the item `A-06`), case aside.
// An item that is `done` is needed by nothing and needs nothing any more, as in the
// advice before a run (map-file.ts openDepsIn).
// A map that cannot be read is a problem: the pair is then never told apart as free. A
// feature that no map names gets a note: whether it needs the other cannot be told.
//
// Importable: dependencyOf, mapNotes, mapsAt, Maps.

import { posix } from "node:path";
import { realPath } from "../skills/_shared/real-path.mjs";
import { type EffortMap, type MapItem, openDepsIn } from "./map-file.ts";
import { readMaps } from "./map-read.ts";
import type { Dependency, Side } from "./overlap-kinds.ts";

export type Maps = readonly (EffortMap & { readonly path: string })[];

/** The maps of the checkout at `root`, why any of them cannot be read (a skipped file that
    may be a damaged map included), and a note for each other file skipped. */
export const mapsAt = (
	root: string,
): {
	readonly maps: Maps;
	readonly problems: readonly string[];
	readonly notes: readonly string[];
} => {
	try {
		const at = realPath(root);
		const { reads, skipped } = readMaps({ root: at, home: at });
		return {
			maps: reads.flatMap(({ map, path }) =>
				map === null ? [] : [{ ...map, path }],
			),
			problems: [
				...reads.flatMap(({ map, path, problems }) =>
					map === null
						? [`${path} cannot be read: ${problems[0] ?? "broken"}`]
						: [],
				),
				...skipped.filter((s) => s.mayHide).map((s) => s.note),
			],
			notes: skipped.filter((s) => !s.mayHide).map((s) => s.note),
		};
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return {
			maps: [],
			problems: [`the maps cannot be read: ${why}`],
			notes: [],
		};
	}
};

const lower = (text: string): string => text.toLowerCase();

/** Whether `item` belongs to the feature of `side`. */
const belongs = ({ feature, branch }: Side) => {
	const names = new Set(
		[feature, branch?.split("/").at(-1)].flatMap((n) => (n ? [lower(n)] : [])),
	);
	const folder = `.odin/artifacts/features/${feature}/`;
	return ({ id, ref }: MapItem): boolean =>
		names.has(lower(id)) ||
		(feature !== null &&
			ref !== undefined &&
			posix.normalize(ref).startsWith(folder));
};

/** The chain of item ids from one of `from` to one of `to` along `depends_on`, past no
    item that is done, or null. */
const chainOf = (
	items: readonly MapItem[],
	from: readonly MapItem[],
	to: ReadonlySet<string>,
): string[] | null => {
	const openDeps = openDepsIn(items);
	const seen = new Set<string>();
	const queue = from.map((item) => ({ item, chain: [item.id] }));
	for (let step = queue.shift(); step !== undefined; step = queue.shift()) {
		const { item, chain } = step;
		if (chain.length > 1 && to.has(item.id)) return chain;
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		for (const dep of openDeps(item))
			queue.push({ item: dep, chain: [...chain, dep.id] });
	}
	return null;
};

const nameOf = (side: Side): string => side.feature ?? side.path;

/** Whether `needs` needs `given` in `map`, as a Dependency. */
const needIn = (
	map: EffortMap & { readonly path: string },
	needs: Side,
	given: Side,
): Dependency | null => {
	const from = map.items.filter(belongs(needs));
	const to = new Set(map.items.filter(belongs(given)).map(({ id }) => id));
	if (from.length === 0 || to.size === 0) return null;
	const chain = chainOf(map.items, from, to);
	if (chain === null) return null;
	return {
		map: map.path,
		needs: needs.path,
		reason: `${nameOf(needs)} needs ${nameOf(given)} (${map.path}: ${chain.join(" -> ")})`,
	};
};

/** One note for each of `sides` that no item of `maps` belongs to. */
export const mapNotes = (maps: Maps, sides: readonly Side[]): string[] =>
	sides
		.filter((side) => !maps.some(({ items }) => items.some(belongs(side))))
		.map((side) => `${nameOf(side)}: not in any map, dependency unknown`);

/** The first map that says one of the two needs the other, or null. */
export const dependencyOf = (
	maps: Maps,
	one: Side,
	two: Side,
): Dependency | null => {
	for (const map of maps) {
		const found = needIn(map, one, two) ?? needIn(map, two, one);
		if (found !== null) return found;
	}
	return null;
};
