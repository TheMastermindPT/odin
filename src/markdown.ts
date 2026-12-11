// markdown.ts — the small, fence-aware Markdown reading `odin packet` needs: a document
// cut into its heading sections, sections dropped by title, and headings moved down so a
// slice's own `##` headings sit below the packet's. A heading inside a code fence (or an
// unterminated one, read to the end of the text, as fences.mjs reports it) is content.
// Text is LF; callers normalize CRLF before.

import { parseFences } from "../skills/_shared/fences.mjs";
import type { Markdown } from "./packet-types.ts";

const HEADING = /^(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

/** One heading section: its heading line (or none for the text before the first) and
    every line up to the next heading of its level or higher. */
export type Section = {
	readonly level: number;
	readonly title: string;
	readonly lines: readonly string[];
};

/** The 1-based [start, end] line spans of the code fences of `text`. */
const fenceSpans = (text: Markdown): (readonly [number, number])[] => {
	const { fences, unterminated } = parseFences(text);
	const spans = fences.map((f) => [f.start, f.end] as const);
	if (!unterminated) return spans;
	return [...spans, [unterminated.start, text.split("\n").length] as const];
};

/** The 0-based indexes of the lines inside code fences, as `text.split("\n")` numbers
    them (a CRLF text numbers its lines the same way). */
export const fencedIndexes = (text: Markdown): ReadonlySet<number> =>
	new Set(
		fenceSpans(text).flatMap(([start, end]) =>
			Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i),
		),
	);

type Heading = { readonly level: number; readonly title: string };
type Line = { readonly text: string; readonly heading?: Heading };

/** The heading `line` is, or undefined. */
const headingOf = (line: Markdown): Heading | undefined => {
	const m = HEADING.exec(line);
	const [, hashes, title] = m ?? [];
	return hashes && title !== undefined
		? { level: hashes.length, title }
		: undefined;
};

/** Each line of `text`, with its heading when it is one outside a fence. */
const readLines = (text: Markdown): Line[] => {
	const fenced = fencedIndexes(text);
	return text.split("\n").map((line, i) => {
		const heading = fenced.has(i) ? undefined : headingOf(line);
		return heading ? { text: line, heading } : { text: line };
	});
};

/** The lines of `text` outside code fences. */
export const unfencedLines = (text: Markdown): string[] => {
	const fenced = fencedIndexes(text);
	return text.split("\n").filter((_, i) => !fenced.has(i));
};

/** The titles of every heading of `text` outside code fences, in order. */
export const headingTitles = (text: Markdown): string[] =>
	readLines(text).flatMap((line) => (line.heading ? [line.heading.title] : []));

/** True when `line` is a heading of `level` or higher (fewer `#`). */
const closes = (line: Line, level: number): boolean =>
	line.heading !== undefined && line.heading.level <= level;

/** `text` cut at every heading of level `level` or higher (fewer `#`): the text before
    the first such heading has level 0 and an empty title. */
export const sectionsOf = (text: Markdown, level = 2): Section[] => {
	const sections: { level: number; title: string; lines: string[] }[] = [
		{ level: 0, title: "", lines: [] },
	];
	for (const line of readLines(text)) {
		if (line.heading && closes(line, level))
			sections.push({ ...line.heading, lines: [] });
		sections.at(-1)?.lines.push(line.text);
	}
	return sections;
};

/** Every section (at any level) whose title `matches`, each with its sub-sections: one
    nested in another is also listed on its own. */
export const findSections = (
	text: Markdown,
	matches: (title: string) => boolean,
): Section[] => {
	const lines = readLines(text);
	return lines.flatMap(({ heading }, start) => {
		if (!heading || !matches(heading.title)) return [];
		const after = lines
			.slice(start + 1)
			.findIndex((l) => closes(l, heading.level));
		const end = after === -1 ? lines.length : start + 1 + after;
		return [{ ...heading, lines: lines.slice(start, end).map((l) => l.text) }];
	});
};

/** The first section (at any level) whose title `matches`, with its sub-sections. */
export const findSection = (
	text: Markdown,
	matches: (title: string) => boolean,
): Section | undefined => findSections(text, matches)[0];

/** The level of the section being dropped after `line`: 0 while keeping. */
const dropLevel = (
	dropping: number,
	line: Line,
	matches: (title: string) => boolean,
): number => {
	const { heading } = line;
	if (!heading) return dropping;
	const inside = dropping > 0 && heading.level > dropping;
	if (inside) return dropping;
	return matches(heading.title) ? heading.level : 0;
};

/** `text` without every section (at any level, with its sub-sections) whose title
    `matches`. */
export const dropSections = (
	text: Markdown,
	matches: (title: string) => boolean,
): string => {
	const kept: string[] = [];
	let dropping = 0;
	for (const line of readLines(text)) {
		dropping = dropLevel(dropping, line, matches);
		if (!dropping) kept.push(line.text);
	}
	return kept.join("\n");
};

/** `text` with each heading outside a fence moved `by` levels down (at most `######`). */
export const demoteHeadings = (text: Markdown, by = 2): string =>
	readLines(text)
		.map(({ text: line, heading }) =>
			heading
				? `${"#".repeat(Math.min(6, heading.level + by))} ${heading.title}`
				: line,
		)
		.join("\n");

/** `lines` without leading and trailing blank lines, joined. */
export const trimBlank = (lines: readonly string[]): string =>
	lines
		.join("\n")
		.replace(/^(?:[ \t]*\n)+/, "")
		.trimEnd();
