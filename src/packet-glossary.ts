// packet-glossary.ts — the optional GLOSSARY.md at the repository root: the
// repository's own terms, which `odin packet` shows in section 4 (Guardrails) of every
// mode, beside the rules and standing decisions. Read from the working tree, like the
// rule files (packet-rules.ts).
//
// - No GLOSSARY.md: no glossary part at all, and no diagnostic (zero-config).
// - Present: its text, CRLF read as LF, headings moved two levels down so they sit below
//   the packet's own `##` sections, cut to GLOSSARY_CAPS on a line boundary (so neither
//   a line nor a multi-byte character is ever split), with a `glossary truncated: kept
//   N of M lines|bytes` note when a cap cut it. A cut that would land inside a code
//   fence (fences.mjs's rules) moves back to just before the fence opens, so the kept
//   text never leaves a fence open to swallow the packet's next sections; a fence the
//   author left open in a whole glossary is closed, with a diagnostic.
// - A link to a missing file, a folder, or a file that cannot be read throws: the packet
//   is broken naming why, never built as if there were no glossary
//   (degrade-distinguishes-broken; the odin-config.mjs dangling-link rule).

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseFences } from "../skills/_shared/fences.mjs";
import { type JsonSchema, schema } from "./contract.ts";
import { demoteHeadings, trimBlank } from "./markdown.ts";
import { notAvailable } from "./packet-model.ts";
import type {
	AbsPath,
	Glossary,
	GlossaryData,
	Markdown,
	Notes,
	UnclosedFence,
} from "./packet-types.ts";

const GLOSSARY_FILE = "GLOSSARY.md";

/** At most this much of the glossary reaches the packet: 200 lines, 16 KiB. */
const GLOSSARY_CAPS = { lines: 200, bytes: 16_384 } as const;

const TRUNCATED = ["lines", "bytes"] as const;

/** The glossary's size fields: where it is, how big it is, and how much was kept. */
export const GLOSSARY_FIELDS: { readonly [name: string]: JsonSchema } = {
	path: schema.string(),
	lines: schema.integer(),
	bytes: schema.integer(),
	kept_lines: schema.integer(),
	kept_bytes: schema.integer(),
	truncated: schema.oneOf(schema.null(), schema.oneOfValues(TRUNCATED)),
};

export const GLOSSARY_SCHEMA: JsonSchema = schema.oneOf(
	schema.null(),
	schema.object(GLOSSARY_FIELDS),
);

const errorCode = (error: unknown): string =>
	(error as { code?: string } | null)?.code ?? String(error);

/** The text of GLOSSARY.md under `root`, or null when there is none; throws when it is
    there but is no readable file. */
const readGlossaryText = (root: AbsPath): string | null => {
	const path = join(root, GLOSSARY_FILE);
	if (!lstatSync(path, { throwIfNoEntry: false })) return null;
	const target = statSync(path, { throwIfNoEntry: false });
	if (!target) throw new Error(`${GLOSSARY_FILE} is a link to a missing file`);
	if (target.isDirectory())
		throw new Error(`${GLOSSARY_FILE} is a folder, not a file`);
	try {
		return readFileSync(path, "utf-8");
	} catch (error) {
		throw new Error(`${GLOSSARY_FILE} cannot be read (${errorCode(error)})`);
	}
};

/** The lines of LF `text`, each with its LF (the last may have none). */
const linesOf = (text: Markdown): string[] =>
	text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The cap that `line`, after `kept` lines of `keptBytes`, would cross, or null. */
const capCrossed = (
	kept: number,
	keptBytes: number,
	line: string,
): GlossaryData["truncated"] => {
	if (kept === GLOSSARY_CAPS.lines) return "lines";
	return keptBytes + Buffer.byteLength(line) > GLOSSARY_CAPS.bytes
		? "bytes"
		: null;
};

/** How many whole lines of `lines` fit GLOSSARY_CAPS, and the cap that cut them (null
    when every line fits); the first cap reached wins. */
const fitCaps = (
	lines: readonly string[],
): { kept: number; truncated: GlossaryData["truncated"] } => {
	let keptBytes = 0;
	let kept = 0;
	for (const line of lines) {
		const truncated = capCrossed(kept, keptBytes, line);
		if (truncated) return { kept, truncated };
		kept += 1;
		keptBytes += Buffer.byteLength(line);
	}
	return { kept, truncated: null };
};

/** The code fences of `text` (fences.mjs's rules) as 1-based line spans, an unclosed
    one running past the end; its opener is `unclosed`. */
const fencesOf = (
	text: Markdown,
): { spans: Span[]; unclosed: UnclosedFence | null } => {
	const { fences, unterminated } = parseFences(text);
	const spans = fences.map((f) => ({ start: f.start, end: f.end }));
	if (unterminated === null) return { spans, unclosed: null };
	const { start, marker, ticks } = unterminated;
	return {
		spans: [...spans, { start, end: Number.POSITIVE_INFINITY }],
		unclosed: { line: start, marker, ticks },
	};
};

type Span = { readonly start: number; readonly end: number };

/** `kept` lines moved back to just before the code fence that they open but do not
    close, so a cut never leaves a fence open (S8); unchanged otherwise. 0 when that
    fence opens on line 1. */
const outsideFence = (spans: readonly Span[], kept: number): number => {
	const cut = spans.find(({ start, end }) => start <= kept && end > kept);
	return cut ? cut.start - 1 : kept;
};

/** `text` (LF) cut to GLOSSARY_CAPS: whole lines only, first cap reached wins, never
    inside a code fence; a fence the whole text leaves open is `unclosed`. */
const capGlossary = (text: Markdown): Glossary => {
	const lines = linesOf(text);
	const fit = fitCaps(lines);
	const { spans, unclosed } = fencesOf(text);
	const kept = fit.truncated ? outsideFence(spans, fit.kept) : fit.kept;
	const keptText = lines.slice(0, kept).join("");
	return {
		data: {
			path: GLOSSARY_FILE,
			lines: lines.length,
			bytes: Buffer.byteLength(text),
			kept_lines: kept,
			kept_bytes: Buffer.byteLength(keptText),
			truncated: fit.truncated,
		},
		kept: keptText,
		unclosed: fit.truncated ? null : unclosed,
	};
};

/** A UTF-8 byte order mark at the start of the file. */
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

/** The repository's GLOSSARY.md, capped, or null when it has none; throws on one that
    is there but cannot be read as a file. */
export const readGlossary = (root: AbsPath): Glossary | null => {
	const text = readGlossaryText(root);
	if (text === null) return null;
	return capGlossary(text.replace(BOM, "").replace(/\r\n/g, "\n"));
};

/** `data.sections.guardrails.glossary`: null when the repository has no glossary. */
export const glossaryData = (glossary: Glossary | null): GlossaryData | null =>
	glossary?.data ?? null;

const truncationNote = (data: GlossaryData): string | null => {
	if (!data.truncated) return null;
	const [kept, total] =
		data.truncated === "lines"
			? [data.kept_lines, data.lines]
			: [data.kept_bytes, data.bytes];
	return `glossary truncated: kept ${kept} of ${total} ${data.truncated}`;
};

export const GLOSSARY_EMPTY = `${GLOSSARY_FILE} is empty`;
const GLOSSARY_HEAD = `Glossary (\`${GLOSSARY_FILE}\`, the repository's terms; use them as defined):`;

const unclosedNote = (unclosed: UnclosedFence | null): string | null =>
	unclosed &&
	`${GLOSSARY_FILE}: the code fence opened on line ${unclosed.line} never closes; closed before the next section`;

/** The kept glossary, headings moved down, a fence the author left open closed by a
    line of its own marker, so it never swallows the packet's next sections; "" when
    nothing but blank lines was kept. */
export const glossaryText = ({ kept, unclosed }: Glossary): string => {
	const text = trimBlank(demoteHeadings(kept).split("\n"));
	return unclosed ? `${text}\n${unclosed.marker.repeat(unclosed.ticks)}` : text;
};

/** What the glossary's reader is told about it: a truncation, an unclosed fence. */
export const glossaryNotes = (glossary: Glossary): string[] =>
	[truncationNote(glossary.data), unclosedNote(glossary.unclosed)].filter(
		(note): note is string => note !== null,
	);

/** The glossary part of section 4 (no lines when there is no glossary); adds a
    diagnostic for an empty, a truncated or an unclosed-fence one. */
export const glossaryBlock = (
	glossary: Glossary | null,
	notes: Notes,
): string[] => {
	if (!glossary) return [];
	const said = glossaryNotes(glossary);
	const shown = [
		glossaryText(glossary),
		...said.map((note) => `- ${note}`),
	].filter(Boolean);
	notes.push(...said);
	if (!shown.length) notes.push(GLOSSARY_EMPTY);
	const body = shown.length ? shown : [`- ${notAvailable(GLOSSARY_EMPTY)}`];
	return [GLOSSARY_HEAD, "", body.join("\n\n"), ""];
};
