// map-issue-text.ts: the text of a map item's GitHub issue, as `odin map publish`
// (map-publish.ts) writes it: the item's marker, one sentence naming the item, its
// dependencies, its `ref`. The dependencies sit between NEEDS_START and NEEDS_END, one
// line each with the reason the map's `needs` gives (map-needs.ts) or the words that
// there is none; an epic's own slices and tasks are listed as its contents.
//
// Of an issue that exists, only that part belongs to the map: withNeeds replaces it, and
// every other byte of the text, whatever people wrote around it, stays. An issue without
// the item's marker is not the map's, and its text is never changed.
// Pure: no gh, no file system.

import type { EffortMap, MapItem } from "./map-file.ts";
import { isDependency } from "./map-needs.ts";

const NEEDS_START = "<!-- odin-map-needs -->";
const NEEDS_END = "<!-- /odin-map-needs -->";
const NO_REASON = "**no reason given in the map**";

export const markerOf = (effort: string, id: string): string =>
	`<!-- odin-map:${effort}:${id} -->`;

/** `text` on one line, unable to open an HTML comment (so never a marker). */
const inline = (text: string): string =>
	text.trim().replace(/\s+/g, " ").replaceAll("<", "&lt;");

/** The dependencies of `item` as its issue shows them; "" when it has none. */
export const needsText = (map: EffortMap, item: MapItem): string => {
	const byId = new Map(map.items.map((i) => [i.id, i]));
	const waits = (dep: string) => isDependency(item, byId.get(dep));
	const reasonOf = (dep: string): string | undefined =>
		Object.hasOwn(item.needs ?? {}, dep) ? item.needs?.[dep] : undefined;
	const lineOf = (dep: string): string => {
		const reason = reasonOf(dep);
		const name = `- \`${inline(dep)}\``;
		if (reason !== undefined) return `${name}: ${inline(reason)}`;
		return waits(dep) ? `${name}: ${NO_REASON}` : name;
	};
	const listOf = (head: string, deps: readonly string[]): string[] =>
		deps.length === 0 ? [] : [[head, "", ...deps.map(lineOf)].join("\n")];
	const lists = [
		...listOf("Depends on:", item.depends_on.filter(waits)),
		...listOf(
			"Contains:",
			item.depends_on.filter((dep) => !waits(dep)),
		),
	];
	return lists.length === 0
		? ""
		: [NEEDS_START, lists.join("\n\n"), NEEDS_END].join("\n");
};

/** The whole text of the issue publish creates for `item`. */
export const issueText = (
	map: EffortMap,
	item: MapItem,
	path: string,
): string => {
	const needs = needsText(map, item);
	return `${[
		markerOf(map.effort, item.id),
		`${item.kind} \`${item.id}\` of the effort map \`${path}\` (${map.title}).`,
		...(needs === "" ? [] : [needs]),
		...(item.ref === undefined ? [] : [`Ref: \`${item.ref}\``]),
	].join("\n\n")}\n`;
};

/** An issue's text with its dependencies as the map has them now, or why it cannot be
    written: `foreign` (no marker of the item) or `damaged` (its dependency part is not
    exactly one start and one end). */
export type NeedsEdit =
	| { readonly kind: "text"; readonly body: string }
	| { readonly kind: "foreign" }
	| { readonly kind: "damaged" };

/** The dependencies' line as publish wrote it before it gave reasons. An id with a
    space, or words added by hand, do not match: that line then stays. */
const OLD_LINE = /^(?:\r?\n){2}Depends on: [^\s,]+(?:, [^\s,]+)*\.(?=\r?\n|$)/;

/** What follows the marker up to where the dependencies go: the item's sentence. */
const SENTENCE = /^(?:\r?\n){2}[^\r\n]+/;

type Span = { readonly from: number; readonly to: number };

/** Where the dependency part is, with the blank line before it; null when damaged. */
const partOf = (body: string): Span | "none" | null => {
	const starts = body.split(NEEDS_START).length - 1;
	const ends = body.split(NEEDS_END).length - 1;
	if (starts === 0 && ends === 0) return "none";
	const from = body.indexOf(NEEDS_START);
	const end = body.indexOf(NEEDS_END);
	if (starts !== 1 || ends !== 1 || end < from) return null;
	const gap = /(?:\r?\n){0,2}$/.exec(body.slice(0, from))?.[0].length ?? 0;
	return { from: from - gap, to: end + NEEDS_END.length };
};

/** Where the part goes in a text that has none: after the item's sentence, over the
    old dependencies' line if it is there. */
const placeFor = (body: string, marker: string): Span => {
	const afterMarker = body.indexOf(marker) + marker.length;
	const sentence = SENTENCE.exec(body.slice(afterMarker))?.[0].length ?? 0;
	const from = afterMarker + sentence;
	const old = OLD_LINE.exec(body.slice(from))?.[0].length ?? 0;
	return { from, to: from + old };
};

/** `body`, the text of the issue that holds `marker`, with `needs` as its dependency
    part. The same text comes back when it already says so, whatever its line ends. */
export const withNeeds = (
	body: string,
	marker: string,
	needs: string,
): NeedsEdit => {
	if (!body.includes(marker)) return { kind: "foreign" };
	const part = partOf(body);
	if (part === null) return { kind: "damaged" };
	const { from, to } = part === "none" ? placeFor(body, marker) : part;
	const now = body.slice(from, to);
	if (now.replaceAll("\r\n", "\n").trim() === needs)
		return { kind: "text", body };
	const gap = /^(?:\r?\n)*/.exec(now)?.[0] || "\n\n";
	const next = needs === "" ? "" : `${gap}${needs}`;
	return { kind: "text", body: body.slice(0, from) + next + body.slice(to) };
};
