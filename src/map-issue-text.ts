// map-issue-text.ts: the text `odin map publish` (map-publish.ts) gives a NEW GitHub
// issue: the item's marker, one sentence naming the item, its dependencies, its `ref`.
// Each dependency has a line with the reason the map's `needs` gives (map-needs.ts) or
// the words that there is none; an epic's own slices and tasks are its contents. The text
// of an issue that exists is never changed.
// Pure: no gh, no file system.

import { parseFences } from "../skills/_shared/fences.mjs";
import type { EffortMap, MapItem } from "./map-file.ts";
import { isDependency } from "./map-needs.ts";

const markerOf = (effort: string, id: string): string =>
	`<!-- odin-map:${effort}:${id} -->`;

/** A reason as its issue shows it: on one line. */
export const oneLine = (text: string): string =>
	text.trim().replace(/\s+/g, " ");

/** `text` as a code span, where GitHub reads no mention, issue number, link, image or
    HTML: its backtick run is longer than any inside. */
const asCode = (text: string): string => {
	const runs = (text.match(/`+/g) ?? []).map((run) => run.length);
	const ticks = "`".repeat(Math.max(0, ...runs) + 1);
	const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
	return `${ticks}${pad}${text}${pad}${ticks}`;
};

/** The lists of `item`'s dependencies, then of an epic's contents; an empty one is
    left out. */
const needsLists = (map: EffortMap, item: MapItem): string[] => {
	const byId = new Map(map.items.map((i) => [i.id, i]));
	const waits = (dep: string) => isDependency(item, byId.get(dep));
	const reasons = new Map(Object.entries(item.needs ?? {}));
	const lineOf = (dep: string): string => {
		const reason = reasons.get(dep);
		const name = `- ${asCode(oneLine(dep))}`;
		if (reason !== undefined) return `${name}: ${asCode(oneLine(reason))}`;
		return waits(dep) ? `${name}: no reason given in the map` : name;
	};
	const listOf = (head: string, deps: readonly string[]): string[] =>
		deps.length === 0 ? [] : [`${head}\n\n${deps.map(lineOf).join("\n")}`];
	return [
		...listOf("Depends on:", item.depends_on.filter(waits)),
		...listOf(
			"Contains:",
			item.depends_on.filter((dep) => !waits(dep)),
		),
	];
};

/** The text of the issue publish creates for `item`. */
export const issueText = (
	map: EffortMap,
	item: MapItem,
	path: string,
): string =>
	`${[
		markerOf(map.effort, item.id),
		`${item.kind} \`${item.id}\` of the effort map \`${path}\` (${map.title}).`,
		...needsLists(map, item),
		...(item.ref === undefined ? [] : [`Ref: \`${item.ref}\``]),
	].join("\n\n")}\n`;

/** True when `body` is the issue of item `id`: the marker is a line of its own, outside
    every code fence. A quoted marker (fenced, indented, inside a line) does not count. */
export const isIssueOf = (
	body: string,
	effort: string,
	id: string,
): boolean => {
	const { fences, unterminated } = parseFences(body);
	const fenced = (line: number): boolean =>
		fences.some((f) => f.start <= line && line <= f.end) ||
		(unterminated !== null && unterminated.start <= line);
	const marker = markerOf(effort, id);
	return body
		.split(/\r?\n/)
		.some((line, i) => line.trimEnd() === marker && !fenced(i + 1));
};
