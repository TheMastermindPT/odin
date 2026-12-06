// packet-glossary.ts — the optional GLOSSARY.md at the repository root: the
// repository's own terms, which `odin packet` shows in section 4 (Guardrails) of every
// mode, beside the rules and standing decisions. Read from the working tree, like the
// rule files (packet-rules.ts).
//
// - No GLOSSARY.md: no glossary part at all, and no diagnostic (zero-config).
// - Present: its text, CRLF read as LF, headings moved two levels down so they sit below
//   the packet's own `##` sections, cut to GLOSSARY_CAPS on a line boundary (so neither
//   a line nor a multi-byte character is ever split), with a `glossary truncated: kept
//   N of M lines|bytes` note when a cap cut it.
// - A link to a missing file, a folder, or a file that cannot be read throws: the packet
//   is broken naming why, never built as if there were no glossary
//   (degrade-distinguishes-broken; the odin-config.mjs dangling-link rule).

import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type JsonSchema, schema } from "./contract.ts";
import { demoteHeadings, trimBlank } from "./markdown.ts";
import { notAvailable } from "./packet-model.ts";
import type {
	AbsPath,
	Glossary,
	GlossaryData,
	Markdown,
	Notes,
} from "./packet-types.ts";

const GLOSSARY_FILE = "GLOSSARY.md";

/** At most this much of the glossary reaches the packet: 200 lines, 16 KiB. */
const GLOSSARY_CAPS = { lines: 200, bytes: 16_384 } as const;

const TRUNCATED = ["lines", "bytes"] as const;

export const GLOSSARY_SCHEMA: JsonSchema = schema.oneOf(
	schema.null(),
	schema.object({
		path: schema.string(),
		lines: schema.integer(),
		bytes: schema.integer(),
		kept_lines: schema.integer(),
		kept_bytes: schema.integer(),
		truncated: schema.oneOf(schema.null(), schema.oneOfValues(TRUNCATED)),
	}),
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

/** `text` (LF) cut to GLOSSARY_CAPS: whole lines only, first cap reached wins. */
const capGlossary = (text: Markdown): Glossary => {
	const lines = linesOf(text);
	let keptBytes = 0;
	let kept = 0;
	let truncated: GlossaryData["truncated"] = null;
	for (const line of lines) {
		truncated = capCrossed(kept, keptBytes, line);
		if (truncated) break;
		kept += 1;
		keptBytes += Buffer.byteLength(line);
	}
	return {
		data: {
			path: GLOSSARY_FILE,
			lines: lines.length,
			bytes: Buffer.byteLength(text),
			kept_lines: kept,
			kept_bytes: keptBytes,
			truncated,
		},
		kept: lines.slice(0, kept).join(""),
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

const EMPTY = `${GLOSSARY_FILE} is empty`;
const GLOSSARY_HEAD = `Glossary (\`${GLOSSARY_FILE}\`, the repository's terms; use them as defined):`;

/** The glossary part of section 4 (no lines when there is no glossary); adds a
    diagnostic for an empty or a truncated one. */
export const glossaryBlock = (
	glossary: Glossary | null,
	notes: Notes,
): string[] => {
	if (!glossary) return [];
	const text = trimBlank(demoteHeadings(glossary.kept).split("\n"));
	const note = truncationNote(glossary.data);
	const shown = [text, note && `- ${note}`].filter(Boolean);
	if (note) notes.push(note);
	if (!shown.length) notes.push(EMPTY);
	const body = shown.length ? shown : [`- ${notAvailable(EMPTY)}`];
	return [GLOSSARY_HEAD, "", body.join("\n\n"), ""];
};
