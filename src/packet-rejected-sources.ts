// packet-rejected-sources.ts — the files `odin packet`'s Already rejected section reads:
// the findings stores under `.odin/artifacts/reviews/` and
// `.odin/artifacts/architecture-reviews/` (store.mjs's `<review>.json`), and the
// mechanism options runs under `.odin/evidence/` (`mechanism-options-*.md`, the rows of
// agents/mechanism-scout.md plus the `chosen:` line dimension-sweep-and-checkpoint.md has
// the author append). Both are read from the feature's home and, when it differs, from
// the repository under review; a file reached twice counts once.
//
// What counts: a store finding `rejected`, or `withdrawn` with verify `Falsified` (a
// `Resolved` one was a real bug, fixed); an options row not chosen, with a `fails at:`
// location, or none for `n/a`. A store that is not JSON or not store-shaped, and an
// options file with several `chosen:` lines, an unknown choice, no row that parses (unless
// it says `options: 0`) or a count its rows do not explain, is corrupt: skipped with a
// diagnostic and never guessed at. An options file whose rows have no `chosen:` line is
// still being decided: undecided, with a diagnostic, not corrupt.
// Rows that parse are never lost to what stands beside them: a missing count, a line that
// looks like a row but is none, and any other text are diagnostics. Each diagnostic of an
// options file ends with the format it must have.
// A folder that cannot be listed or read is corrupt too, with a diagnostic, never a throw.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import { SHARED_ENUMS } from "../skills/_shared/store.mjs";
import type { AbsPath, Markdown, Notes, RepoPath } from "./packet-types.ts";

/** Every kind of Already rejected entry, in the order the section ranks them: a
    `decision` is a rejected option `odin decide` logged (packet-decisions.ts). */
export const KINDS = ["rejected", "falsified", "decision", "option"] as const;
export type RejectedKind = (typeof KINDS)[number];

/** One location a source item cites; `quoted` is null for an options row. */
export type Citation = {
	readonly path: RepoPath;
	readonly line: number;
	readonly endLine: number;
	readonly quoted: readonly string[] | null;
};

/** One rejected finding or option not chosen, before it is matched to a touched file. */
export type SourceItem = {
	readonly kind: RejectedKind;
	/** The finding id, or `OPTION <n>`: unique within its source file. */
	readonly id: string;
	/** The source file as the packet shows it (relative to the folder it was found in). */
	readonly source: string;
	/** The source file's canonical path: two stores shown alike stay apart by it. */
	readonly store: AbsPath;
	readonly claim: string;
	readonly reason: string;
	readonly citations: readonly Citation[];
};

export type Sources = {
	readonly items: readonly SourceItem[];
	/** The corrupt source files, as shown. */
	readonly corrupt: readonly string[];
	/** The options files with no `chosen:` line yet. */
	readonly undecided: readonly Undecided[];
	/** The options files with a line that looks like a row and was not read. */
	readonly unread: readonly string[];
};

/** An options file still being decided: as shown, and the locations its rows name. */
export type Undecided = {
	readonly source: string;
	readonly citations: readonly Citation[];
};

const STORE_DIRS = [
	".odin/artifacts/reviews",
	".odin/artifacts/architecture-reviews",
];
const EVIDENCE_DIR = ".odin/evidence";
const OPTIONS_FILE = /^mechanism-options-.*\.md$/;

const isInside = (abs: AbsPath, base: AbsPath) =>
	abs === base || abs.startsWith(`${base}/`);

type Found = { readonly abs: AbsPath; readonly shown: string };

/** A folder (or link) that could not be listed or read, as shown, and why. */
type Unreadable = { readonly shown: string; readonly why: string };

/** One search: the names it wants, the bases a link may lead into (null: links are not
    followed), and the folders that could not be read so far. */
type Walk = {
	readonly base: AbsPath;
	readonly wanted: RegExp;
	readonly links: readonly AbsPath[] | null;
	readonly unreadable: Unreadable[];
};

/** One read of the folder or link at `path`, and what stands for it when it throws. */
type Guarded<T> = {
	readonly path: string;
	readonly read: () => T;
	readonly fallback: T;
};

/** `read()`, or `fallback` with `path` recorded as unreadable when it throws. */
const guarded = <T>(walk: Walk, { path, read, fallback }: Guarded<T>): T => {
	try {
		return read();
	} catch (error) {
		walk.unreadable.push({
			shown: path.slice(walk.base.length + 1),
			why: (error as Error).message,
		});
		return fallback;
	}
};

const isFileAt = (path: string) => existsSync(path) && statSync(path).isFile();
const isDirAt = (path: string) =>
	existsSync(path) && statSync(path).isDirectory();

/** The canonical target of the link `path` when it is a file inside one of the links'
    bases. */
const linkTarget = (walk: Walk, path: string): AbsPath[] => {
	const { links } = walk;
	if (!links) return [];
	const read = () => {
		const target = realPosix(path);
		const inside = links.some((base) => isInside(target, base));
		return inside && isFileAt(target) ? [target] : [];
	};
	return guarded(walk, { path, read, fallback: [] });
};

/** The files under `dir` the walk wants, recursively; a folder that cannot be listed is
    recorded, never thrown. A symbolic link is followed only when the walk follows links
    and it resolves to a file inside one of their bases. */
const walkDir = (walk: Walk, dir: AbsPath): AbsPath[] =>
	guarded(walk, {
		path: dir,
		read: () => readdirSync(dir, { withFileTypes: true }),
		fallback: [],
	}).flatMap((entry): AbsPath[] => {
		const path = `${dir}/${entry.name}`;
		if (entry.isDirectory()) return walkDir(walk, path);
		if (!walk.wanted.test(entry.name)) return [];
		if (entry.isFile()) return [realPosix(path)];
		return entry.isSymbolicLink() ? linkTarget(walk, path) : [];
	});

/** The wanted files under `base/rel`, canonical and inside `base`, sorted; none when
    the folder is missing or leaves `base`, and a folder that cannot be read recorded. */
const filesUnder = (walk: Walk & { readonly rel: string }): AbsPath[] => {
	const { base, rel } = walk;
	const dir = `${base}/${rel}`;
	const inBase = () => isDirAt(dir) && isInside(realPosix(dir), base);
	if (!guarded(walk, { path: dir, read: inBase, fallback: false })) return [];
	return walkDir(walk, dir)
		.filter((abs) => isInside(abs, base))
		.sort();
};

/** Every wanted file under `rel` of each base, canonical and once each, in a stable
    order, shown relative to the base it was first found under; plus the folders that
    could not be read. */
const findFiles = (
	bases: readonly AbsPath[],
	rels: readonly string[],
	wanted: RegExp,
	followLinks: boolean,
): { found: Found[]; unreadable: Unreadable[] } => {
	const seen = new Map<AbsPath, string>();
	const unreadable: Unreadable[] = [];
	const links = followLinks ? bases : null;
	for (const base of bases)
		for (const rel of rels)
			for (const abs of filesUnder({ base, rel, wanted, links, unreadable }))
				if (!seen.has(abs)) seen.set(abs, abs.slice(base.length + 1));
	return {
		found: [...seen].map(([abs, shown]) => ({ abs, shown })),
		unreadable,
	};
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";
const isLine = (value: unknown): value is number =>
	Number.isInteger(value) && Number(value) >= 1;
const noteOf = (value: unknown): string =>
	typeof value === "string" ? value : "";

const hasLocation = (ev: unknown): ev is Record<string, unknown> =>
	isRecord(ev) && isText(ev.path) && isLine(ev.startLine);
/** An absent endLine, or one at or after the start line. */
const endLineFits = (ev: Record<string, unknown>) =>
	ev.endLine == null ||
	(isLine(ev.endLine) && ev.endLine >= Number(ev.startLine));
const isTextList = (value: unknown) =>
	Array.isArray(value) && value.length > 0 && value.every(isText);

/** Why evidence entry `ev` is not store-shaped, or null. */
const evidenceProblem = (ev: unknown): string | null => {
	if (!hasLocation(ev)) return "an evidence entry has no path or startLine";
	if (!endLineFits(ev))
		return "an evidence entry has an endLine before its startLine";
	return isTextList(ev.quoted) ? null : "an evidence entry has no quoted lines";
};

const hasIdentity = (f: unknown): f is Record<string, unknown> =>
	isRecord(f) && isText(f.id) && isText(f.title);

/** Why finding `f` is not store-shaped, or null. */
const findingProblem = (f: unknown): string | null => {
	if (!hasIdentity(f)) return "a finding has no id or title";
	if (!SHARED_ENUMS.status.includes(String(f.status)))
		return `finding ${f.id} has an unknown status`;
	if (!Array.isArray(f.evidence) || f.evidence.length === 0)
		return `finding ${f.id} has no evidence`;
	const bad = f.evidence.map(evidenceProblem).find((p) => p !== null);
	return bad ? `finding ${f.id}: ${bad}` : null;
};

const kindOfFinding = (f: Record<string, unknown>): RejectedKind | null => {
	if (f.status === "rejected") return "rejected";
	return f.status === "withdrawn" && f.verify === "Falsified"
		? "falsified"
		: null;
};

/** A cited path in the repo's form: `/` separators, no leading `./`. */
const repoForm = (path: string): string =>
	path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");

const citationOf = (ev: Record<string, unknown>): Citation => ({
	path: repoForm(String(ev.path)),
	line: Number(ev.startLine),
	endLine: Number(ev.endLine ?? ev.startLine),
	quoted: (ev.quoted as string[]).map(String),
});

/** A source item as a reader makes it, before its file's canonical path is added. */
type Item = Omit<SourceItem, "store">;

/** What makes a file that was read doubtful, and whether a row of it was not read. */
type Doubts = { readonly reasons: readonly string[]; readonly unread: boolean };

type Read =
	| { readonly items: readonly Item[]; readonly doubts?: Doubts }
	| { readonly corrupt: string; readonly expected?: string }
	| {
			readonly skipped: string;
			readonly expected: string;
			readonly citations: readonly Citation[];
			readonly doubts: Doubts;
	  };

/** The rejected findings of the store `text`, or why it is corrupt. */
const readStore = (text: string, source: RepoPath): Read => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { corrupt: `invalid JSON (${(error as Error).message})` };
	}
	if (!isRecord(parsed) || !Array.isArray(parsed.findings))
		return { corrupt: "not a findings store (no findings array)" };
	const problem = parsed.findings.map(findingProblem).find((p) => p !== null);
	if (problem) return { corrupt: problem };
	const findings = parsed.findings as Record<string, unknown>[];
	return {
		items: findings.flatMap((f): Item[] => {
			const kind = kindOfFinding(f);
			if (!kind) return [];
			const note = kind === "rejected" ? f.statusNote : f.verifyNote;
			return [
				{
					kind,
					id: String(f.id),
					source,
					claim: String(f.title),
					reason: noteOf(note),
					citations: (f.evidence as Record<string, unknown>[]).map(citationOf),
				},
			];
		}),
	};
};

const OPTION_ROW =
	/^OPTION (\d+) \| (.+?) \| fails when: (.*?) \| fails at: (.*?) \| switch cost: .*? \| grounding: .*$/;
/** What an options file must hold, and the guide that shows it. */
const OPTIONS_FORMAT =
	"expected the scout's `OPTION <n> | <mechanism> | fails when: ... | fails at: <path:line or n/a> | switch cost: ... | grounding: ...` rows unchanged, then `options: <k>`, then `chosen: OPTION <n>` or `chosen: author`, with the optional lines `author before: <mechanism>` first, `model: <model>` after the rows and `outcome: <kept, improved, switched or first choice>` last, and no free prose; see Mechanism Options in skills/_shared/dimension-sweep-and-checkpoint.md";
const OPTION_START = /^\W*OPTION\s+\d+\b/;
// A misspelled row: a row's own fields, or a word like `OPTION` with a number.
const ROW_LIKE = /\|\s*fails (?:when|at):|^\W*opt\w*\s*#?\d+\s*[|:.)-]/i;
// The lines the scout may write after its rows.
const TRAILER = /^(?:anchored|fewer than two real options):/;
// The author's own lines: the mechanism held before the scout ran, and what came of it.
const AUTHOR_BEFORE = /^author before:\s*\S/;
const OUTCOME = /^outcome:\s*(?:kept|improved: \S.*|switched|first choice)\s*$/;
// The model the scout was asked to run on.
const MODEL = /^model:\s*\S+$/;
const OPTION_COUNT = /^options:\s*(\d+)$/;
const CHOSEN = /^chosen:\s*(.*?)\s*$/;
const LOCATION = /^`?(.+?):(\d+)(?:-(\d+))?`?$/;

/** One line of an options file, trimmed. */
type Line = string;

type OptionRow = {
	readonly n: string;
	readonly mechanism: string;
	readonly failsWhen: string;
	/** Null for `fails at: n/a`. */
	readonly at: Citation | null;
};

/** The row `line` parsed, or why it does not parse. */
const parseRow = (line: Line): OptionRow | string => {
	const m = OPTION_ROW.exec(line);
	if (!m) return `a row does not parse: ${line.slice(0, 40)}`;
	const [, n = "", mechanism = "", failsWhen = "", failsAt = ""] = m;
	if (failsAt.trim() === "n/a") return { n, mechanism, failsWhen, at: null };
	const loc = LOCATION.exec(failsAt.trim());
	const [, path = "", start = "", end] = loc ?? [];
	// A path that still holds `:<line>` is two locations read as one.
	if (!loc || /:\d/.test(path))
		return `OPTION ${n} has no single fails at: path:line`;
	const at = {
		path: repoForm(path),
		line: Number(start),
		endLine: Number(end ?? start),
		quoted: null,
	};
	return { n, mechanism, failsWhen, at };
};

/** The option numbers `chosen` leaves out: every row for `author`, else all but one. */
const notChosen = (
	rows: readonly OptionRow[],
	chosen: string,
): OptionRow[] | string => {
	if (chosen === "author") return [...rows];
	const n = /^OPTION (\d+)$/.exec(chosen)?.[1];
	if (n === undefined) return `unknown choice: chosen: ${chosen}`;
	if (!rows.some((r) => r.n === n)) return `chosen: OPTION ${n} is not a row`;
	return rows.filter((r) => r.n !== n);
};

type Lines = {
	readonly rows: readonly OptionRow[];
	/** The lines that look like a row and do not parse as one. */
	readonly suspects: readonly Line[];
	readonly others: readonly Line[];
};

const sortLines = (lines: readonly Line[]): Lines => {
	const rows: OptionRow[] = [];
	const suspects: Line[] = [];
	const others: Line[] = [];
	for (const line of lines) {
		const row = OPTION_START.test(line) ? parseRow(line) : null;
		if (row !== null && typeof row !== "string") rows.push(row);
		else if (row !== null || ROW_LIKE.test(line)) suspects.push(line);
		else others.push(line);
	}
	return { rows, suspects, others };
};

/** Why an options file without a row that parses is malformed, or null. */
const noRowProblem = (
	[suspect]: readonly Line[],
	counts: readonly number[],
): string | null => {
	if (suspect !== undefined) {
		const why = parseRow(suspect);
		return typeof why === "string" ? why : "it has no OPTION row";
	}
	if (counts.length === 0) return "it has no OPTION row";
	const wrong = counts.find((k) => k !== 0);
	return wrong === undefined ? null : `\`options: ${wrong}\` but no OPTION row`;
};

/** Why the rows of an options file are malformed, or null: a count is right when it is
    the rows read, with or without the lines that only look like one. */
const rowsProblem = (
	{ rows, suspects }: Lines,
	counts: readonly number[],
): string | null => {
	if (rows.length === 0) return noRowProblem(suspects, counts);
	if (new Set(rows.map((r) => r.n)).size !== rows.length)
		return "an OPTION number repeats";
	const wrong = counts.find(
		(k) => k < rows.length || k > rows.length + suspects.length,
	);
	return wrong === undefined
		? null
		: `\`options: ${wrong}\` but ${rows.length} OPTION row(s)`;
};

const malformed = (why: string): Read => ({
	corrupt: `malformed: ${why}`,
	expected: OPTIONS_FORMAT,
});

/** `line` as a diagnostic quotes it: its start, or the secret rule it hits. */
const quoted = (line: Line): string => {
	const rule = lineRuleIds(line)[0];
	return rule ? `[redacted: ${rule}]` : `\`${line.slice(0, 40)}\``;
};

const isExpected = (line: Line): boolean =>
	[/^$/, OPTION_COUNT, CHOSEN, TRAILER, AUTHOR_BEFORE, MODEL, OUTCOME].some(
		(re) => re.test(line),
	);

/** What the guide does not allow in an options file whose rows were read anyway. */
const doubtsOf = ({ suspects, others }: Lines, counted: boolean): Doubts => ({
	reasons: [
		...(counted
			? []
			: ["has no `options: <k>` line, so a lost row would not show"]),
		...suspects.map(
			(l) => `a line looks like an option row but is none: ${quoted(l)}`,
		),
		...others
			.filter((l) => !isExpected(l))
			.slice(0, 1)
			.map((l) => `holds more than the scout's reply, first: ${quoted(l)}`),
	],
	unread: suspects.length > 0,
});

/** A run that got no reply: its file was started with the author's own line, and the
    scout never answered (or has not yet). Nothing in it was lost, so it is no bad file. */
const hasNoReply = (lines: readonly Line[]): boolean => {
	const written = lines.filter((l) => l !== "");
	return written.length > 0 && written.every((l) => AUTHOR_BEFORE.test(l));
};

const NO_REPLY: Read = {
	skipped: "holds only the author's mechanism, so that run has no scout reply",
	expected: "",
	citations: [],
	doubts: { reasons: [], unread: false },
};

/** The options not chosen in the `lines` of a run the scout answered. */
const readReply = (lines: readonly Line[], source: RepoPath): Read => {
	const sorted = sortLines(lines);
	const counts = lines.flatMap((l) => OPTION_COUNT.exec(l)?.[1] ?? []);
	const problem = rowsProblem(sorted, counts.map(Number));
	if (problem !== null) return malformed(problem);
	const { rows } = sorted;
	const doubts = doubtsOf(sorted, counts.length > 0);
	const chosen = lines.flatMap((l) => CHOSEN.exec(l)?.[1] ?? []);
	if (chosen.length === 0)
		return {
			skipped: "has no `chosen:` line",
			expected: OPTIONS_FORMAT,
			citations: rows.flatMap((r) => r.at ?? []),
			doubts,
		};
	if (chosen.length > 1) return malformed(`${chosen.length} \`chosen:\` lines`);
	const left = notChosen(rows, chosen[0] ?? "");
	if (typeof left === "string") return malformed(left);
	return {
		items: left.map(
			(r): Item => ({
				kind: "option",
				id: `OPTION ${r.n}`,
				source,
				claim: r.mechanism,
				reason: r.failsWhen,
				citations: r.at ? [r.at] : [],
			}),
		),
		doubts,
	};
};

/** The options not chosen of the options file `text`. */
const readOptions = (text: Markdown, source: RepoPath): Read => {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.trim());
	return hasNoReply(lines) ? NO_REPLY : readReply(lines, source);
};

/** Reads one found file with `reader`; a file that cannot be read is corrupt. */
const readOne = (
	found: Found,
	reader: (text: string, source: RepoPath) => Read,
): Read => {
	try {
		return reader(readFileSync(found.abs, "utf-8"), found.shown);
	} catch (error) {
		return { corrupt: `unreadable (${(error as Error).message})` };
	}
};

/** The diagnostic for a source file not read, or read with doubts; else none. */
const noteOfRead = (shown: RepoPath, read: Read): string[] => {
	const doubts = "corrupt" in read ? [] : (read.doubts?.reasons ?? []);
	const expected = `; ${OPTIONS_FORMAT}`;
	if ("items" in read)
		return doubts.length
			? [
					`already rejected: ${shown} read, but: ${doubts.join("; ")}${expected}`,
				]
			: [];
	const why = "corrupt" in read ? read.corrupt : read.skipped;
	return [
		`already rejected: ${shown} skipped: ${[why, ...doubts].join("; ")}${read.expected ? `; ${read.expected}` : ""}`,
	];
};

/** Every rejected item of the stores and options files under `bases` (the feature's
    home first); each corrupt or skipped file adds a diagnostic to `notes`. */
export const readSources = (
	bases: readonly AbsPath[],
	notes: Notes,
): Sources => {
	const items: SourceItem[] = [];
	const corrupt: string[] = [];
	const undecided: Undecided[] = [];
	const unread: string[] = [];
	const stores = findFiles(bases, STORE_DIRS, /\.json$/, true);
	const options = findFiles(bases, [EVIDENCE_DIR], OPTIONS_FILE, false);
	for (const { shown, why } of [...stores.unreadable, ...options.unreadable]) {
		corrupt.push(shown);
		notes.push(`already rejected: ${shown} skipped: unreadable (${why})`);
	}
	const files: [Found, typeof readStore][] = [
		...stores.found.map((f): [Found, typeof readStore] => [f, readStore]),
		...options.found.map((f): [Found, typeof readStore] => [f, readOptions]),
	];
	for (const [found, reader] of files) {
		const read = readOne(found, reader);
		if (!("corrupt" in read) && read.doubts?.unread) unread.push(found.shown);
		notes.push(...noteOfRead(found.shown, read));
		if ("items" in read) {
			items.push(...read.items.map((item) => ({ ...item, store: found.abs })));
			continue;
		}
		if ("corrupt" in read) corrupt.push(found.shown);
		else undecided.push({ source: found.shown, citations: read.citations });
	}
	return { items, corrupt, undecided, unread };
};
