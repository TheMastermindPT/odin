// packet-writeset-text.ts: the write-set a slice's normative text lists: every path in
// backticks inside its write-set sections, or on a list item labelled that way
// (`- **Write set**: \`src/a.ts\`, \`src/b.ts\``) with its wrapped lines and nested
// bullets; a `\` in a path is read as `/`.
//
// A section is a heading that is one of HEADINGS in full (`Write set`, `Files:`,
// `Paths (planned)`): all of them count. With none, the first heading that only starts
// with such a name counts (`Files this slice changes`); beside a real one such a heading
// often lists what NOT to change, so it is left out, and reported.
//
// On a list item or a table row every token that reads as a path counts. In prose one
// with no folder must also look like a file: a known name or extension, a dotfile, a
// glob. Git settles the rest: a token it tracks is a file. The write-set bounds what a
// slice may change, so a doubtful token counts, and every other one is reported, except
// code in what a list item says about its file (readItem). A Test Contract nested in a section is left to its own parser (test-contract.mjs).

import {
	CITE_EXT,
	extOf,
	isCiConfig,
	isContainerFile,
	isManifest,
	isMedia,
	SCHEMA_KINDS,
} from "../skills/_shared/source-vocab.mjs";
import {
	dropSections,
	findSections,
	headingTitles,
	type Section,
} from "./markdown.ts";
import type { Markdown } from "./packet-types.ts";

// The write-set names the skills write: `Write set`, a plan phase's `Changes Required`,
// the design's Next Slice "affected source/test paths", and the older names.
const NAME =
	"write[- ]?set|files|changes required|affected(?: (?:source|test)(?:/test| and test)?)? (?:paths|files)|allowed (?:paths|files|writes)";
// `Paths` and its kin are everyday words: they count as a whole title only.
const WHOLE_TITLE = new RegExp(
	`^(?:${NAME}|(?:changed )?paths|changed files)\\s*(?:$|[:(])`,
	"i",
);
const LOOSE_TITLE = new RegExp(`^(?:${NAME})\\b`, "i");
const HEADINGS = [
	"Write set",
	"Files",
	"Paths",
	"Changed paths",
	"Changed files",
	"Changes Required",
	"Affected paths",
	"Affected files",
	"Affected source/test paths",
	"Allowed paths",
	"Allowed files",
	"Allowed writes",
];
const LABEL_LINE = new RegExp(
	`^\\s*[-*]\\s+(?:\\*\\*)?(?:${NAME})(?:\\*\\*)?\\s*:(?:\\*\\*)?(.*)$`,
	"i",
);

/** True for a token git tracks: a file's path, or the end of one. */
export type IsTracked = (token: string) => boolean;

export type ListedWriteSet = {
	readonly paths: readonly string[];
	/** The backticked tokens of the write-set not read as a file, for the developer to
	    look at (readItem). */
	readonly left: readonly string[];
	/** The titles that only start like a write-set's, beside a real one. */
	readonly skipped: readonly string[];
};

// A path with an extension or a folder; the characters of a routing folder (`[id]`,
// `(group)`, `$id`) only beside a `/`, since without one they are a call or an index.
const PLAIN_PATH = /^[\w.@~+*/-]+$/;
const ROUTE_PATH = /^(?=.*\/)[\w.@~+*/()[\]$-]+$/;
const readsAsPath = (token: string): boolean =>
	ROUTE_PATH.test(token) || (PLAIN_PATH.test(token) && /\.\w+$/.test(token));

// The file extensions a slice names besides CITE_EXT's: no word that is also a common
// method or property (`log`, `map`, `env`).
const MORE_FILE_EXT = new Set(
	"mdx txt html htm xml svg vue svelte astro less sass jsonc json5 ini cfg conf csv sh bash ps1 cmd bat c h cc cpp hpp ex exs dart lua zig hs clj jl vb sol kts csproj tf gradle lock ipynb snap patch c4".split(
		" ",
	),
);
const FILE_NAME =
	/(?:^|\/)(?:(?:GNU)?[Mm]akefile|Procfile|Rakefile|[Jj]ustfile|Jenkinsfile|Vagrantfile|Brewfile|Caddyfile|LICENSE|NOTICE|CODEOWNERS)$/;
// A call on a web handler's argument, though `json` is a file extension.
const HANDLER_CALL = /^(?:req|res)\.json$/;

/** True for a token named like a file the repository vocabulary knows. */
const isKnownFile = (token: string): boolean =>
	!/\s/.test(token) &&
	(FILE_NAME.test(token) ||
		isManifest(token) ||
		isContainerFile(token) ||
		isCiConfig(token) ||
		SCHEMA_KINDS.some(([, matches]) => matches(token)));

/** True for a path in prose that is not a dotted name in code. */
const isFileInProse = (token: string): boolean => {
	if (/^\.|[/*]/.test(token)) return true;
	if (HANDLER_CALL.test(token)) return false;
	const ext = extOf(token);
	return CITE_EXT.has(ext) || MORE_FILE_EXT.has(ext) || isMedia(token);
};

/** A list item or table row with its wrapped lines (`listed`), or a line of prose. */
type Item = { readonly listed: boolean; readonly lines: readonly string[] };

const isFile =
	(listed: boolean, isTracked: IsTracked) =>
	(text: string): boolean =>
		isKnownFile(text) ||
		(readsAsPath(text) && (listed || isFileInProse(text))) ||
		isTracked(text);

const LISTED = /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/;

/** The items of `lines`; the lines before the first marker are one, listed or not as
    `listed` says. */
const itemsOf = (lines: readonly string[], listed = false): Item[] => {
	const items: { listed: boolean; lines: string[] }[] = [{ listed, lines: [] }];
	for (const line of lines) {
		const starts = LISTED.test(line);
		// An indented or blank line keeps the item open.
		if (starts || /^\S/.test(line)) items.push({ listed: starts, lines: [] });
		items.at(-1)?.lines.push(line);
	}
	return items;
};

// What may stand between two names of one enumeration: `a`, `b` (new) and `c`.
const JOINED =
	/^[\s*_]*(?:\([^)]*\))?[\s*_,;+&]*(?:(?:and|or|plus)\b)?[\s*_]*$/;

/** The backticked tokens of `lines`, `\` read as `/` (a Windows-typed path), in runs of
    those written as one enumeration. */
const runsOf = (lines: readonly string[]): string[][] => {
	const text = lines.join("\n");
	const runs: string[][] = [];
	let end = 0;
	for (const m of text.matchAll(/`([^`\n]+)`/g)) {
		const token = (m[1] ?? "").replaceAll("\\", "/").trim();
		const run = runs.at(-1);
		if (run && JOINED.test(text.slice(end, m.index))) run.push(token);
		else runs.push([token]);
		end = m.index + m[0].length;
	}
	return runs;
};

// Words that can be a file's name, and words that look like a path though they were not
// read as one (`src/my file.ts`): a folder, or an extension.
const NAME_LIKE = /^[\w.@~+*/ -]+$/;
const PATH_LIKE = /[\w\])*]\/[\w[(*]|\.[a-z]\w*$/i;

type Read = { readonly paths: string[]; readonly left: string[] };

/** The files `item` names and the other tokens to tell the developer about. Beside its
    file, a list item says in code what changes there (`<main>`, `load()`): such a token is told only when it looks like a path, or like one more name
    in the enumeration that holds the file. */
const readItem =
	(isTracked: IsTracked) =>
	({ listed, lines }: Item): Read => {
		const isPath = isFile(listed, isTracked);
		const runs = runsOf(lines);
		const tokens = runs.flat();
		const paths = tokens.filter(isPath);
		const others = tokens.filter((text) => !isPath(text));
		if (!listed || paths.length === 0) return { paths, left: others };
		const beside = runs.filter((run) => run.some(isPath)).flat();
		const isTold = (text: string) =>
			PATH_LIKE.test(text) || (NAME_LIKE.test(text) && beside.includes(text));
		return { paths, left: others.filter(isTold) };
	};

/** The write-set sections of `normative`, and the titles left out. */
const sectionsOfWriteSet = (
	normative: Markdown,
): { readonly sections: readonly Section[]; readonly skipped: string[] } => {
	const whole = findSections(normative, (t) => WHOLE_TITLE.test(t));
	const loose = findSections(
		normative,
		(t) => LOOSE_TITLE.test(t) && !WHOLE_TITLE.test(t),
	);
	const sections = whole.length ? whole : loose.slice(0, 1);
	return {
		sections,
		skipped: loose.filter((s) => !sections.includes(s)).map((s) => s.title),
	};
};

const isContract = (title: string) => /^test contract\b/i.test(title);

/** The column `line`'s text starts at, a tab moving to the next multiple of 4. */
const indentOf = (line: string): number =>
	[...(/^[ \t]*/.exec(line)?.[0] ?? "")].reduce(
		(col, ch) => (ch === "\t" ? col + 4 - (col % 4) : col + 1),
		0,
	);

const HEADING_LINE = /^\s*#{1,6}(?:\s|$)/;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;

/** The fence open after `line`, given the one open before it (`undefined`: none). */
const fenceAfter = (
	open: string | undefined,
	line: string,
): string | undefined => {
	const mark = FENCE_LINE.exec(line)?.[1];
	if (!mark) return open;
	if (open === undefined) return mark.slice(0, 3);
	return mark.startsWith(open) ? undefined : open;
};

/** True when `line`, outside a fence, ends an item whose marker sits at `marker`. */
const endsItem = (line: string, marker: number): boolean =>
	HEADING_LINE.test(line) || indentOf(line) <= marker;

/** The lines after a labelled item at `lines[at]` that still belong to it: each one
    indented past the label's marker (a wrapped line, a nested bullet), up to the first
    line as far left as the marker or a heading. Blank lines hold no token, and a code
    fence inside the item, with what it holds, is skipped. */
const labelTail = (lines: readonly string[], at: number): string[] => {
	const marker = indentOf(lines[at] ?? "");
	const tail: string[] = [];
	let fence: string | undefined;
	for (const line of lines.slice(at + 1).filter((l) => /\S/.test(l))) {
		const inFence = fence !== undefined;
		if (!inFence && endsItem(line, marker)) break;
		fence = fenceAfter(fence, line);
		if (!inFence && fence === undefined) tail.push(line);
	}
	return tail;
};

/** Every list item labelled as a write-set (`- **Write set**: ...`), its wrapped lines
    and nested bullets included (odin#70). */
const labelledItems = (normative: Markdown): Item[] => {
	const lines = normative.split("\n");
	return lines.flatMap((line, at) => {
		const first = LABEL_LINE.exec(line)?.[1];
		if (first === undefined) return [];
		const items = itemsOf([` ${first}`, ...labelTail(lines, at)], true);
		return items.map((item) => ({ ...item, listed: true }));
	});
};

const sortedUnique = (texts: readonly string[]): string[] =>
	[...new Set(texts)].sort();

/** The write-set the slice's normative text lists; its lists are sorted and unique. */
export const listedWriteSet = (
	normative: Markdown,
	isTracked: IsTracked,
): ListedWriteSet => {
	const { sections, skipped } = sectionsOfWriteSet(normative);
	// A nested Test Contract is its parser's to read: a pin's file is not the slice's.
	const inSections = sections.flatMap((s) =>
		itemsOf(dropSections(s.lines.slice(1).join("\n"), isContract).split("\n")),
	);
	const read = [...inSections, ...labelledItems(normative)].map(
		readItem(isTracked),
	);
	const paths = sortedUnique(read.flatMap((item) => item.paths));
	return {
		paths,
		left: sortedUnique(read.flatMap((item) => item.left)).filter(
			(text) => !paths.includes(text),
		),
		skipped: sortedUnique(skipped),
	};
};

const ticks = (names: readonly string[]): string =>
	names.map((name) => `\`${name}\``).join(", ");

/** The headings that open a write-set, and those the slice has. */
export const headingsHint = (normative: Markdown): string =>
	`accepted headings: ${ticks(HEADINGS)}; headings in the slice: ${ticks(headingTitles(normative)) || "none"}`;

/** What a write-set names that was not read as part of it, or "" for nothing. */
export const leftOutNote = ({
	left,
	skipped,
}: Pick<ListedWriteSet, "left" | "skipped">): string =>
	[
		...(left.length
			? [
					`not read as a file: ${ticks(left)} (put each file on its own list item)`,
				]
			: []),
		...(skipped.length
			? [`not read as a write-set section: ${ticks(skipped)}`]
			: []),
	].join("; ");
