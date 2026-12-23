// run-advice.ts: how many features are worth running at once, from the project's maps
// (docs/maps/, map-read.ts) in the main checkout. Past what the map lets start, one more
// `odin run` gains nothing. It is advice: nothing is refused, and without a map nothing is
// said. A map that cannot be read is said to be one, never taken for no map.
//   can run now   a slice or task that is `todo`, not a person's, with every item it
//                 depends on `done`. A phase (`epic`) is no step: it closes after its items;
//   waits for     the unfinished items at the start of the chains before the other steps.
//
// Importable: adviceOf, adviceFrom.

import { realPath } from "../skills/_shared/real-path.mjs";
import type { EffortMap, MapItem } from "./map-file.ts";
import { type MapRead, readMaps } from "./map-read.ts";
import { plain } from "./run-show.ts";

const MOST_NAMES = 8;

const listed = (names: readonly string[]): string =>
	names.length <= MOST_NAMES
		? names.join(", ")
		: `${names.slice(0, MOST_NAMES).join(", ")} and ${names.length - MOST_NAMES} more`;

const nameOf = ({ id, title }: MapItem): string => `${id} (${plain(title)})`;

/** The steps of `items` that can start, those under way, and those that wait, with what
    they wait for. */
const stepsOf = (items: readonly MapItem[]) => {
	const byId = new Map(items.map((item) => [item.id, item]));
	const openDeps = ({ depends_on }: MapItem): readonly MapItem[] =>
		depends_on
			.flatMap((id) => byId.get(id) ?? [])
			.filter(({ status }) => status !== "done");
	const roots = new Map<string, MapItem>();
	const seen = new Set<string>();
	const walk = (item: MapItem): void => {
		if (seen.has(item.id)) return;
		seen.add(item.id);
		const deps = openDeps(item);
		if (deps.length === 0) roots.set(item.id, item);
		for (const dep of deps) walk(dep);
	};
	const steps = items.filter(({ kind }) => kind !== "epic");
	const todo = steps.filter(({ status }) => status === "todo");
	const waiting = todo.filter((item) => openDeps(item).length > 0);
	for (const item of waiting) walk(item);
	return {
		ready: todo.filter(
			(item) => !waiting.includes(item) && item.owner !== "human",
		),
		busy: steps.filter(({ status }) => ["doing", "review"].includes(status)),
		waiting,
		roots: [...roots.keys()],
	};
};

/** What the map says, on one line; null when no step of it is left to start. */
export const adviceFrom = ({ effort, items }: EffortMap): string | null => {
	const { ready, busy, waiting, roots } = stepsOf(items);
	if (ready.length + waiting.length === 0) return null;
	const can =
		ready.length === 0
			? "nothing new can run now"
			: `${ready.length} can run now: ${listed(ready.map(nameOf))}`;
	return [
		`map ${effort}: ${can}`,
		...(busy.length === 0
			? []
			: [`under way: ${listed(busy.map(({ id }) => id))}`]),
		...(waiting.length === 0
			? []
			: [
					`${ready.length === 0 ? "the next steps wait" : "the others wait"} for ${listed(roots)}`,
				]),
	].join("; ");
};

const lineOf = ({ map, path, problems }: MapRead): string | null =>
	map === null
		? `${path} cannot be read, so it does not say how many can run now (${problems[0] ?? "odin map check says why"})`
		: adviceFrom(map);

/** The advice of every map in the checkout at `root`, one line each, then one for each
    file there that is not read as a map. */
export const adviceOf = (root: string): readonly string[] => {
	try {
		const at = realPath(root);
		const { reads, skipped } = readMaps({ root: at, home: at });
		return [
			...reads.flatMap((map) => lineOf(map) ?? []),
			...skipped.map((s) => s.note),
		];
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return [`the maps cannot be read: ${why}`];
	}
};
