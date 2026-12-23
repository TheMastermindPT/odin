// decision-log.ts — the decision log `odin decide` writes and `odin packet` (and W3c S3's
// `odin status`) read: one immutable file per decision at
// `<home>/.odin/decisions/log/<UTC yyyymmddThhmmssZ>-<slug of choice, max 40>-<4 hex>.md`.
//
// A file holds flat frontmatter (`kind: decision-log`, `target`, `owner`, `decided`,
// `session_id`; never `status`, so regen-decisions-index.mjs could never take it for a
// standing decision even if it read the folder, which it does not), short summary lines
// (Choice, Rejected, Source, Cites) for a human, and the record itself: a fenced JSON
// block with the info string `odin-decision` and `schema_version: 1`, its fence longer
// than any backtick run in the JSON. Only the JSON block is read back; a file without
// one, with JSON that does not parse or a record that fails the schema check is skipped
// with a diagnostic naming it (degrade-distinguishes-broken), never read as no decision.
//
// Importable: LOG_DIR, OWNERS, oneLine, short, writeDecision, decisionsFor and their types.

import { randomBytes } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Provenance } from "../skills/_shared/approval.mjs";
import type { AbsPath, RepoPath } from "./packet-types.ts";

export const LOG_DIR = ".odin/decisions/log";
export const OWNERS = ["human", "lead"] as const;
export type Owner = (typeof OWNERS)[number];

const SCHEMA_VERSION = 1;
const INFO = "odin-decision";
const SLUG_MAX = 40;
const SUMMARY_MAX = 200;
const NAME_TRIES = 8;

export type Cite = { readonly path: RepoPath; readonly line: number };

/** One decision as the JSON block holds it. */
export type DecisionRecord = {
	readonly schema_version: typeof SCHEMA_VERSION;
	readonly target: RepoPath;
	readonly choice: string;
	readonly rejected: readonly string[];
	readonly owner: Owner;
	readonly source: string;
	readonly decided: string;
	readonly session_id: string | null;
	readonly cites: readonly Cite[];
	readonly provenance: Provenance | null;
};

/** A decision read back: its record, the file as shown (`.odin/decisions/log/<name>`)
    and its canonical path. */
export type DecisionEntry = DecisionRecord & {
	readonly file: string;
	readonly abs: AbsPath;
};

export type DecisionLog = {
	/** Newest first. */
	readonly entries: readonly DecisionEntry[];
	readonly diagnostics: readonly string[];
	/** The log files skipped, as shown. */
	readonly corrupt: readonly string[];
	/** Why the log folder itself cannot be read (a link to a missing folder, a file,
	    an unlistable folder); null when it can, or when there is none. */
	readonly unreadable: string | null;
};

/** `text` on one line: line breaks and control characters out, spaces collapsed. */
export const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();

/** `text` on one line, at most SUMMARY_MAX characters. */
export const short = (text: string): string => {
	const line = oneLine(text);
	return line.length <= SUMMARY_MAX
		? line
		: `${line.slice(0, SUMMARY_MAX - 1)}…`;
};

/** The file name of `record` before its hex: the UTC time it was decided
    (`20261127T100000Z`) and its choice as a slug (lower case, `-` between words, at
    most 40). */
const stemOf = ({ decided, choice }: DecisionRecord): string => {
	const stamp = decided.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
	const slug =
		choice
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+/, "")
			.slice(0, SLUG_MAX)
			.replace(/-+$/, "") || "decision";
	return `${stamp}-${slug}`;
};

/** A code fence longer than any backtick run in `text`, at least three. */
const fenceFor = (text: string): string => {
	const longest = Math.max(
		0,
		...[...text.matchAll(/`+/g)].map((m) => m[0].length),
	);
	return "`".repeat(Math.max(3, longest + 1));
};

const citeText = (c: Cite) => `${c.path}:${c.line}`;

/** The file text of `record`. */
const renderDecision = (record: DecisionRecord): string => {
	const json = JSON.stringify(record, null, 2);
	const fence = fenceFor(json);
	const listed = (items: readonly string[]) =>
		items.length ? short(items.join("; ")) : "none";
	return [
		"---",
		"kind: decision-log",
		`target: ${record.target}`,
		`owner: ${record.owner}`,
		`decided: ${record.decided}`,
		`session_id: ${record.session_id === null ? "null" : oneLine(record.session_id)}`,
		"---",
		"",
		"# Decision",
		"",
		`- Choice: ${short(record.choice)}`,
		`- Rejected: ${listed(record.rejected)}`,
		`- Source: ${short(record.source)}`,
		`- Cites: ${record.cites.length ? short(record.cites.map(citeText).join(", ")) : "none"}`,
		"",
		`${fence}${INFO}`,
		json,
		fence,
		"",
	].join("\n");
};

const isErrno = (error: unknown, code: string) =>
	(error as NodeJS.ErrnoException | null)?.code === code;

/** Writes `record` as a new file in `<home>/.odin/decisions/log/`, never over another:
    a name already taken (two decisions in one second with the same slug and hex) gets
    new hex. Returns the file as shown and its path. */
export const writeDecision = (
	home: AbsPath,
	record: DecisionRecord,
): { readonly file: string; readonly abs: AbsPath } => {
	const dir = `${home}/${LOG_DIR}`;
	mkdirSync(dir, { recursive: true });
	const text = renderDecision(record);
	const stem = stemOf(record);
	for (let i = 0; i < NAME_TRIES; i++) {
		const name = `${stem}-${randomBytes(2).toString("hex")}.md`;
		try {
			writeFileSync(join(dir, name), text, { flag: "wx" });
			return { file: `${LOG_DIR}/${name}`, abs: `${dir}/${name}` };
		} catch (error) {
			if (!isErrno(error, "EEXIST")) throw error;
		}
	}
	throw new Error(`no free decision file name for ${stem} in ${LOG_DIR}`);
};

// ---- reading -------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";
const isTextOrNull = (value: unknown) =>
	value === null || typeof value === "string";

const isCite = (value: unknown): boolean =>
	isRecord(value) &&
	isText(value.path) &&
	Number.isInteger(value.line) &&
	Number(value.line) >= 1;

const isProvenance = (value: unknown): boolean =>
	value === null ||
	(isRecord(value) &&
		isText(value.asked_at) &&
		isTextOrNull(value.session_id) &&
		Array.isArray(value.questions));

/** The checks a record must pass, each with what its failure says. */
const RECORD_CHECKS: readonly (readonly [
	string,
	(r: Record<string, unknown>) => boolean,
])[] = [
	["schema_version is not 1", (r) => r.schema_version === SCHEMA_VERSION],
	["no target", (r) => isText(r.target)],
	["no choice", (r) => isText(r.choice)],
	[
		"rejected is not a list of texts",
		(r) => Array.isArray(r.rejected) && r.rejected.every(isText),
	],
	["owner is not human or lead", (r) => OWNERS.some((o) => o === r.owner)],
	["no source", (r) => isText(r.source)],
	[
		"decided is not a time",
		(r) => isText(r.decided) && !Number.isNaN(Date.parse(r.decided)),
	],
	["session_id is not a text or null", (r) => isTextOrNull(r.session_id)],
	[
		"cites is not a list of path and line",
		(r) => Array.isArray(r.cites) && r.cites.every(isCite),
	],
	["provenance is malformed", (r) => isProvenance(r.provenance)],
];

const OPENING = new RegExp(`^(\`{3,})${INFO}\\s*$`);

/** The text of the one `odin-decision` block of `text`, or why there is none. */
const blockOf = (text: string): { json: string } | { problem: string } => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const opens = lines.flatMap((l, i) => {
		const fence = OPENING.exec(l)?.[1];
		return fence ? [{ i, fence }] : [];
	});
	const [open] = opens;
	if (!open) return { problem: `no ${INFO} block` };
	if (opens.length > 1) return { problem: `${opens.length} ${INFO} blocks` };
	const close = lines.indexOf(open.fence, open.i + 1);
	if (close === -1) return { problem: `the ${INFO} block is not closed` };
	return { json: lines.slice(open.i + 1, close).join("\n") };
};

/** The record of a log file's `text`, or why it cannot be read. */
const parseDecision = (
	text: string,
): { record: DecisionRecord } | { problem: string } => {
	const block = blockOf(text);
	if ("problem" in block) return block;
	let parsed: unknown;
	try {
		parsed = JSON.parse(block.json);
	} catch {
		// The parser's message quotes the text, which may be private.
		return { problem: "not JSON" };
	}
	if (!isRecord(parsed)) return { problem: "the record is not an object" };
	const failed = RECORD_CHECKS.find(([, ok]) => !ok(parsed));
	if (failed) return { problem: `schema check failed: ${failed[0]}` };
	return { record: parsed as unknown as DecisionRecord };
};

/** The newest first: later `decided`, then the later file name. */
const newestFirst = (a: DecisionEntry, b: DecisionEntry) =>
	Date.parse(b.decided) - Date.parse(a.decided) || b.file.localeCompare(a.file);

type Filter = {
	/** Only decisions whose target is one of these (repository-relative). */
	readonly targets?: readonly RepoPath[];
	/** Only decisions made at or after this time (ISO). */
	readonly since?: string;
};

const keeps = (filter: Filter) => (entry: DecisionEntry) =>
	(filter.targets === undefined || filter.targets.includes(entry.target)) &&
	(filter.since === undefined ||
		Date.parse(entry.decided) >= Date.parse(filter.since));

type Listed = { readonly name: string; readonly isFile: boolean };

/** "absent" when nothing is at `dir`, null for a folder, else why it is no folder (a
    link to a missing folder is there, never absent). */
const folderProblem = (dir: string): "absent" | string | null => {
	if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return "absent";
	const stat = statSync(dir, { throwIfNoEntry: false });
	if (stat === undefined) return "a link to a missing folder";
	return stat.isDirectory() ? null : "not a folder";
};

/** The `.md` entries of `dir`, sorted by name, or why the folder cannot be listed. */
const listLog = (dir: string): { listed: Listed[] } | { problem: string } => {
	try {
		return {
			listed: readdirSync(dir, { withFileTypes: true })
				.filter((e) => e.name.endsWith(".md"))
				.map((e) => ({ name: e.name, isFile: e.isFile() }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		};
	} catch (error) {
		return { problem: (error as Error).message };
	}
};

/** One log file read, or why it is skipped. */
const readEntry = (
	dir: string,
	{ name, isFile }: Listed,
): { entry: DecisionEntry } | { problem: string } => {
	if (!isFile) return { problem: "not a regular file" };
	let text: string;
	try {
		text = readFileSync(join(dir, name), "utf-8");
	} catch (error) {
		return { problem: `unreadable (${(error as Error).message})` };
	}
	const read = parseDecision(text);
	if ("problem" in read) return read;
	return {
		entry: {
			...read.record,
			file: `${LOG_DIR}/${name}`,
			abs: `${dir}/${name}`,
		},
	};
};

/** The decisions logged under `<home>/.odin/decisions/log/` (that folder only, never
    below it), newest first, kept by `filter`; each file skipped adds a diagnostic
    naming it. Nothing at the folder (lstat) is no decision; a link to a missing folder,
    a file in its place or a folder that cannot be listed is `unreadable`, with a
    diagnostic, never no decision. */
export const decisionsFor = (
	home: AbsPath,
	filter: Filter = {},
): DecisionLog => {
	const dir = `${home.replaceAll("\\", "/")}/${LOG_DIR}`;
	const folder = folderProblem(dir);
	if (folder === "absent")
		return { entries: [], diagnostics: [], corrupt: [], unreadable: null };
	const log = folder === null ? listLog(dir) : { problem: folder };
	if ("problem" in log)
		return {
			entries: [],
			diagnostics: [
				`decisions: ${LOG_DIR} skipped: unreadable (${log.problem})`,
			],
			corrupt: [LOG_DIR],
			unreadable: log.problem,
		};
	const entries: DecisionEntry[] = [];
	const diagnostics: string[] = [];
	const corrupt: string[] = [];
	for (const item of log.listed) {
		const read = readEntry(dir, item);
		if ("entry" in read) entries.push(read.entry);
		else {
			const shown = `${LOG_DIR}/${item.name}`;
			corrupt.push(shown);
			diagnostics.push(`decisions: ${shown} skipped: ${read.problem}`);
		}
	}
	return {
		entries: entries.filter(keeps(filter)).sort(newestFirst),
		diagnostics,
		corrupt,
		unreadable: null,
	};
};
