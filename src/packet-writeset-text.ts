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
// slice may change, so a doubtful token counts, and every other one is reported. A Test
// Contract nested in a section is left to its own parser (test-contract.mjs).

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
	/** The backticked tokens of the write-set not read as a file. */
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

type Token = { readonly text: string; readonly listed: boolean };

const isFile = ({ text, listed }: Token, isTracked: IsTracked): boolean =>
	isKnownFile(text) ||
	(readsAsPath(text) && (listed || isFileInProse(text))) ||
	isTracked(text);

/** The backticked tokens of `line`, `\` read as `/` (a Windows-typed path). */
const ticked = (line: string): string[] =>
	[...line.matchAll(/`([^`]+)`/g)].map((m) =>
		(m[1] ?? "").replaceAll("\\", "/").trim(),
	);

const LISTED = /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/;

/** The tokens of a write-set section's `lines`, each with whether a list or table holds
    it. */
const tokensOf = (lines: readonly string[]): Token[] => {
	let listed = false;
	return lines.flatMap((line) => {
		if (LISTED.test(line)) listed = true;
		// An indented or blank line keeps the list open.
		else if (/^\S/.test(line)) listed = false;
		return ticked(line).map((text) => ({ text, listed }));
	});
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

const indentOf = (line: string): number => /^\s*/.exec(line)?.[0].length ?? 0;

/** The lines after a labelled item at `lines[at]` that still belong to it: each one
    indented past the label's marker (a wrapped line, a nested bullet), up to the first
    line as far left as the marker; blank lines between them hold no token. */
const labelTail = (lines: readonly string[], at: number): string[] => {
	const marker = indentOf(lines[at] ?? "");
	const filled = lines.slice(at + 1).filter((line) => /\S/.test(line));
	const end = filled.findIndex((line) => indentOf(line) <= marker);
	return end === -1 ? filled : filled.slice(0, end);
};

/** The tokens of every list item labelled as a write-set (`- **Write set**: ...`), its
    wrapped lines and nested bullets included (odin#70). */
const labelledTokens = (normative: Markdown): Token[] => {
	const lines = normative.split("\n");
	return lines.flatMap((line, at) => {
		const first = LABEL_LINE.exec(line)?.[1];
		if (first === undefined) return [];
		return [first, ...labelTail(lines, at)]
			.flatMap(ticked)
			.map((text) => ({ text, listed: true }));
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
	const listed = sections.flatMap((s) =>
		tokensOf(dropSections(s.lines.slice(1).join("\n"), isContract).split("\n")),
	);
	const tokens = [...listed, ...labelledTokens(normative)];
	const paths = sortedUnique(
		tokens.filter((t) => isFile(t, isTracked)).map((t) => t.text),
	);
	return {
		paths,
		left: sortedUnique(tokens.map((t) => t.text)).filter(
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
