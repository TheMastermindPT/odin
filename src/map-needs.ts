// map-needs.ts — the optional `needs` key of an effort map item (map-file.ts): for each
// dependency, in plain words, what the item needs from it.
//
//   a slice or task   gives a reason for every `depends_on` entry;
//   an epic           gives one for every epic it depends on, none for its own items
//                     (the slices and tasks in its `depends_on`).
//
// A missing reason is a note (the check's `uncertain`, rule needs-missing), so a map
// written before `needs` keeps working. `needs` that is not an object, a reason that is
// not a non-empty text, or a reason for an id that is not in `depends_on` is a problem.
// Pure: no file system.

/** What `needs` reads of an item: its id, kind, dependencies and reasons. */
export type NeedsItem = {
	readonly id: string;
	readonly kind: string;
	readonly depends_on: readonly string[];
	readonly needs?: { readonly [dep: string]: string };
};

const isPlainObject = (
	value: unknown,
): value is { readonly [key: string]: unknown } =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

/** The problems of one item's `needs` as written (left out: none). */
export const needsProblems = (needs: unknown, dependsOn: unknown): string[] => {
	if (needs === undefined) return [];
	if (!isPlainObject(needs)) return ["needs must be an object"];
	const deps = Array.isArray(dependsOn) ? dependsOn : [];
	return Object.entries(needs).flatMap(([dep, why]) => [
		...(deps.includes(dep)
			? []
			: [`needs names ${dep}, which is not in depends_on`]),
		...(isText(why) ? [] : [`needs.${dep} must be a non-empty string`]),
	]);
};

/** True when `item` must say why it depends on `dep`: always for a slice or task, only
    for another epic when the item is an epic. */
export const isDependency = (
	item: NeedsItem,
	dep: NeedsItem | undefined,
): boolean => item.kind !== "epic" || dep?.kind === "epic";

/** One note per dependency that has no reason: `item b: depends on a, but needs gives
    no reason (rule: needs-missing)`. */
export const needsNotes = (items: readonly NeedsItem[]): string[] => {
	const byId = new Map(items.map((i) => [i.id, i]));
	return items.flatMap((item) =>
		item.depends_on
			.filter((dep) => isDependency(item, byId.get(dep)))
			.filter((dep) => !Object.hasOwn(item.needs ?? {}, dep))
			.map(
				(dep) =>
					`item ${item.id}: depends on ${dep}, but needs gives no reason (rule: needs-missing)`,
			),
	);
};
