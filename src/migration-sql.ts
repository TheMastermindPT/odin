// migration-sql.ts: what `odin migrations` reads in one migration's text (W4h C). It
// only reads: nothing here runs SQL or code, and nothing it returns holds SQL text.
//
// readSql blanks comments (block comments nest, as in PostgreSQL) and string literals
// ('...' with '' inside) first, keeping every line break, so a statement inside either
// never counts and every match keeps its line. A dollar-quoted body ($$...$$,
// $tag$...$tag$: a DO block or a function) runs with the migration, so it is read as
// SQL itself, its own strings and comments blanked and its comments never markers, up
// to MAX_DEPTH bodies deep. Double-quoted, backtick and bracket identifiers are skipped
// over, never blanked. A string, comment or body still open at the end, or nested too
// deep, is said (`unterminated`), so a file that hides the rest of its text is never
// read as clean. A text with a MySQL form in it (`\'`, `#`, `/*!`) is read a second
// way too, as MySQL: backslash escapes, `#` comments, and `/*! ... */` read as SQL.
// It then finds:
//   destructive   DROP TABLE, DROP COLUMN, RENAME COLUMN, RENAME TO, ALTER COLUMN ...
//                 TYPE, SET NOT NULL, DROP CONSTRAINT, and the ALTER TABLE actions
//                 `DROP c`, `RENAME c TO d`, `ALTER c TYPE x` without COLUMN,
//                 case-insensitive, before any Down section, each with the line its
//                 first word is on
//   contractStep  a line comment `-- odin: contract-step: <reason>` (the expand step
//                 shipped earlier)
//   downSection   a line comment `-- +goose Down` or `-- +migrate Down`
//
// downExport says whether a JS/TS migration exports a `down`, with its comments
// stripped first.

type DestructiveKind =
	| "DROP TABLE"
	| "DROP COLUMN"
	| "RENAME COLUMN"
	| "RENAME TO"
	| "ALTER COLUMN TYPE"
	| "SET NOT NULL"
	| "DROP CONSTRAINT";

export type Destructive = {
	readonly line: number;
	readonly kind: DestructiveKind;
};

export type SqlRead = {
	readonly destructive: readonly Destructive[];
	/** DDL inside a CREATE FUNCTION or CREATE PROCEDURE body: it runs only when the
	    routine is called, so it is a doubt, not a destructive statement. */
	readonly functionBodyDdl: readonly Destructive[];
	/** The lines of each '...' body (after DO, or after AS in a CREATE FUNCTION or
	    CREATE PROCEDURE header) that holds a DDL keyword: such a body is never read as
	    SQL, so it is a doubt, never clean. */
	readonly quotedBodies: readonly number[];
	readonly contractStep: boolean;
	readonly downSection: boolean;
	readonly unterminated: boolean;
};

const IDENTIFIER = String.raw`(?:"[^"]*"|\x60[^\x60]*\x60|\[[^\]]*\]|[^\s;]+)`;

const KINDS: readonly (readonly [DestructiveKind, RegExp])[] = [
	["DROP TABLE", /\bDROP\s+TABLE\b/gi],
	["DROP COLUMN", /\bDROP\s+COLUMN\b/gi],
	["RENAME COLUMN", /\bRENAME\s+COLUMN\b/gi],
	["RENAME TO", /\bRENAME\s+TO\b/gi],
	[
		"ALTER COLUMN TYPE",
		new RegExp(
			String.raw`\bALTER\s+COLUMN\s+${IDENTIFIER}\s+(?:SET\s+DATA\s+)?TYPE\b`,
			"gi",
		),
	],
	["SET NOT NULL", /\bSET\s+NOT\s+NULL\b/gi],
	["DROP CONSTRAINT", /\bDROP\s+CONSTRAINT\b/gi],
];

// An ALTER TABLE action naming a column without COLUMN (`DROP c`, `RENAME c TO d`,
// `ALTER c TYPE x`), read at each action's start: after the table, or a comma outside
// parentheses. A keyword that names no column is never one.
const NOT_A_COLUMN =
	"COLUMN|CONSTRAINT|DEFAULT|NOT|IDENTITY|EXPRESSION|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX|KEY|PARTITION";
const ALTER_TABLE = new RegExp(
	String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${IDENTIFIER}(?:\.${IDENTIFIER})*`,
	"gi",
);
const BARE_ACTIONS: readonly (readonly [DestructiveKind, RegExp])[] = [
	[
		"DROP COLUMN",
		new RegExp(
			String.raw`^\s*DROP\s+(?:IF\s+EXISTS\s+)?(?!(?:${NOT_A_COLUMN})\b)${IDENTIFIER}`,
			"i",
		),
	],
	[
		"RENAME COLUMN",
		new RegExp(
			String.raw`^\s*RENAME\s+(?!(?:TO|COLUMN|CONSTRAINT)\b)${IDENTIFIER}\s+TO\b`,
			"i",
		),
	],
	[
		"ALTER COLUMN TYPE",
		new RegExp(
			String.raw`^\s*ALTER\s+(?!(?:COLUMN|CONSTRAINT)\b)${IDENTIFIER}\s+(?:SET\s+DATA\s+)?TYPE\b`,
			"i",
		),
	],
];

const CONTRACT_STEP = /^\s*odin:\s*contract-step:\s*\S/i;
const DOWN_SECTION = /^\s*\+(?:goose|migrate)\s+down\b/i;

/** A `--` line comment: where it starts in the text, its line, and its text. */
type LineComment = {
	readonly start: number;
	readonly line: number;
	readonly text: string;
};

/** `sql` with its comments and strings blanked, and with function and procedure
    bodies blanked too (`code`); those bodies alone, read as SQL, all else blanked
    (`routines`); its line comments, the lines of its '...' bodies that hold DDL
    (SqlRead), and whether one was left open. */
type Stripped = {
	readonly code: string;
	readonly routines: string;
	readonly comments: readonly LineComment[];
	readonly quotedBodies: readonly number[];
	readonly unterminated: boolean;
};

/** How the text is read: standard SQL ('' inside a string), or MySQL (backslash
    escapes in a string too, `#` to the end of the line a comment, and the inside of
    `/*! ... *\/` read as SQL). */
type Dialect = { readonly mysql: boolean };

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
const QUOTED_IDENTIFIER: { readonly [open: string]: string } = {
	'"': '"',
	"`": "`",
	"[": "]",
};

/** A place in a text: the text and an index into it. */
type At = { readonly sql: string; readonly i: number };

/** A comment, string or identifier: where it ends (exclusive), or -1 when it is left
    open, and whether it is blanked; a dollar-quoted body has its `tag`. */
type Token = {
	readonly end: number;
	readonly blanked: boolean;
	readonly tag?: string;
};

/** The end just past `close` searched from `from`, or -1 when it is not there. */
const endPast = (at: At, close: string, from: number): number => {
	const found = at.sql.indexOf(close, from);
	return found < 0 ? -1 : found + close.length;
};

const lineComment = (at: At): Token => {
	const nl = at.sql.indexOf("\n", at.i);
	return { end: nl < 0 ? at.sql.length : nl, blanked: true };
};

/** The block comment at `at`, its nested `/* ... *\/` included (PostgreSQL). */
const blockComment = (at: At): Token => {
	let depth = 1;
	let k = at.i + 2;
	while (k < at.sql.length) {
		const pair = at.sql.slice(k, k + 2);
		if (pair === "/*") depth += 1;
		else if (pair === "*/") depth -= 1;
		else {
			k += 1;
			continue;
		}
		k += 2;
		if (depth === 0) return { end: k, blanked: true };
	}
	return { end: -1, blanked: true };
};

/** The '...' string at `at` ('' inside it; in MySQL, \x too). */
const quoted =
	({ mysql }: Dialect) =>
	(at: At): Token => {
		let k = at.i + 1;
		while (k < at.sql.length) {
			const c = at.sql.charAt(k);
			if (mysql && c === "\\") k += 2;
			else if (c !== "'") k += 1;
			else if (at.sql.charAt(k + 1) === "'") k += 2;
			else return { end: k + 1, blanked: true };
		}
		return { end: -1, blanked: true };
	};

const dollarQuoted = (at: At): Token | null => {
	const tag = DOLLAR_TAG.exec(at.sql.slice(at.i))?.[0];
	if (tag === undefined) return null;
	return { end: endPast(at, tag, at.i + tag.length), blanked: true, tag };
};

const identifier = (at: At): Token | null => {
	const closer = QUOTED_IDENTIFIER[at.sql.charAt(at.i)];
	if (closer === undefined) return null;
	return { end: endPast(at, closer, at.i + 1), blanked: false };
};

type Reader = (at: At) => Token | null;

/** A MySQL `/*!` or `/*!NNNNN` opener: blanked, so what follows it is read as SQL. */
const versionedOpener = (at: At): Token => {
	const digits = /^\d*/.exec(at.sql.slice(at.i + 3))?.[0] ?? "";
	return { end: at.i + 3 + digits.length, blanked: true };
};

/** A `*\/` outside any comment: the close of a MySQL `/*! ... *\/`, blanked. */
const versionedCloser = (at: At): Token => ({ end: at.i + 2, blanked: true });

const MYSQL_READERS: readonly (readonly [string, Reader])[] = [
	["#", lineComment],
	["/*!", versionedOpener],
	["*/", versionedCloser],
];

// Each token's opening text and its reader; any other character is an identifier
// opener or plain text.
const readersOf = (
	dialect: Dialect,
): readonly (readonly [string, Reader])[] => [
	...(dialect.mysql ? MYSQL_READERS : []),
	["--", lineComment],
	["/*", blockComment],
	["'", quoted(dialect)],
	["$", dollarQuoted],
];

/** The comment, string or identifier at `at`, or null when it starts none. */
const tokenAt = (
	at: At,
	readers: ReturnType<typeof readersOf>,
): Token | null => {
	const reader = readers.find(([open]) => at.sql.startsWith(open, at.i));
	return reader === undefined ? identifier(at) : reader[1](at);
};

const lineAt = (at: At): number => at.sql.slice(0, at.i).split("\n").length;

/** How deep dollar-quoted bodies are read inside each other; deeper is not read. */
const MAX_DEPTH = 3;

/** A piece of the stripped text: its code, its routine bodies, and whether it was
    left open (Stripped). */
type Piece = Omit<Stripped, "comments" | "quotedBodies">;

/** How a piece is read: its depth in dollar-quoted bodies and its dialect. */
type Reading = { readonly depth: number; readonly dialect: Dialect };

const ROUTINE = /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i;

/** True when the statement `code` ends in creates a function or procedure. */
const inRoutine = (code: string): boolean =>
	ROUTINE.test(code.slice(code.lastIndexOf(";") + 1));

/** All of a piece's text read as SQL: each character of its code, or of its routines
    where the code is blank. */
const allOf = ({ code, routines }: Piece): string =>
	Array.from({ length: code.length }, (_, i) =>
		code.charAt(i) === " " ? routines.charAt(i) : code.charAt(i),
	).join("");

/** A dollar-quoted body tagged `tag` read as SQL itself between its blanked tags, into
    the routines when it is a function or procedure body (`routine`). */
const bodyOf = (
	{ text, tag }: { readonly text: string; readonly tag: string },
	{
		routine,
		reading,
	}: { readonly routine: boolean; readonly reading: Reading },
): Piece => {
	const body = strip({
		sql: text.slice(tag.length, text.length - tag.length),
		reading: { ...reading, depth: reading.depth + 1 },
	});
	const edge = blank(tag);
	const unterminated = body.unterminated;
	if (routine)
		return {
			code: blank(text),
			routines: `${edge}${allOf(body)}${edge}`,
			unterminated,
		};
	return {
		code: `${edge}${body.code}${edge}`,
		routines: `${edge}${body.routines}${edge}`,
		unterminated,
	};
};

/** A closed token's text as it goes into the code: kept, blanked, or (a dollar-quoted
    body) read as SQL itself, its comments never markers. */
const codeOf = (
	{ text, token }: { readonly text: string; readonly token: Token },
	{
		routine,
		reading,
	}: { readonly routine: boolean; readonly reading: Reading },
): Piece => {
	const { tag } = token;
	if (tag === undefined)
		return {
			code: token.blanked ? blank(text) : text,
			routines: blank(text),
			unterminated: false,
		};
	if (reading.depth >= MAX_DEPTH)
		return { code: blank(text), routines: blank(text), unterminated: true };
	return bodyOf({ text, tag }, { routine, reading });
};

/** What a strip notes besides its text: its line comments and the lines of its '...'
    bodies that hold DDL (Stripped). */
type Notes = { comments: LineComment[]; quotedBodies: number[] };

/** The word `code` ends in, past any trailing space. */
const lastWord = (code: string): string => {
	let end = code.length;
	while (end > 0 && /\s/.test(code.charAt(end - 1))) end -= 1;
	let start = end;
	while (start > 0 && /\w/.test(code.charAt(start - 1))) start -= 1;
	return code.slice(start, end).toUpperCase();
};

/** True when a '...' string after `code` is a body that runs: right after DO, or
    after AS in a CREATE FUNCTION or CREATE PROCEDURE header. */
const opensBody = (code: string): boolean => {
	const word = lastWord(code);
	return word === "DO" || (word === "AS" && inRoutine(code));
};

const DDL_KEYWORD = /\b(?:CREATE|ALTER|DROP|RENAME|TRUNCATE)\b/i;

/** Notes the token `text` at `i`: a `--` comment, or a '...' body (opensBody) whose
    text, its '' undoubled, holds a DDL keyword. */
const note = (
	notes: Notes,
	{ sql, i, text, code }: At & { readonly text: string; readonly code: string },
): void => {
	if (text.startsWith("--"))
		notes.comments.push({
			start: i,
			line: lineAt({ sql, i }),
			text: text.slice(2),
		});
	else if (
		text.startsWith("'") &&
		DDL_KEYWORD.test(text.slice(1, -1).replaceAll("''", "'")) &&
		opensBody(code)
	)
		notes.quotedBodies.push(lineAt({ sql, i }));
};

/** `sql` stripped (Stripped), read `reading.depth` dollar-quoted bodies deep. */
function strip({
	sql,
	reading,
}: {
	readonly sql: string;
	readonly reading: Reading;
}): Stripped {
	const readers = readersOf(reading.dialect);
	let code = "";
	let routines = "";
	const notes: Notes = { comments: [], quotedBodies: [] };
	let unterminated = false;
	let i = 0;
	while (i < sql.length) {
		const token = tokenAt({ sql, i }, readers);
		if (token === null) {
			const c = sql.charAt(i);
			code += c;
			routines += c === "\n" ? c : " ";
			i += 1;
			continue;
		}
		if (token.end < 0) {
			const rest = blank(sql.slice(i));
			return {
				code: code + rest,
				routines: routines + rest,
				...notes,
				unterminated: true,
			};
		}
		const text = sql.slice(i, token.end);
		note(notes, { sql, i, text, code });
		const routine = token.tag !== undefined && inRoutine(code);
		const read = codeOf({ text, token }, { routine, reading });
		code += read.code;
		routines += read.routines;
		unterminated ||= read.unterminated;
		i = token.end;
	}
	return { code, routines, ...notes, unterminated };
}

/** An ALTER TABLE clause read from `i` up to `end` at the latest. */
type Clause = At & { readonly end: number };

/** The clause read from `at`: it ends at `next` (the next ALTER TABLE) or a GO line
    (T-SQL), whichever comes first. */
const clauseFrom = ({
	sql,
	i,
	next,
}: At & { readonly next: number }): Clause => {
	const go = /^[ \t]*GO[ \t]*\r?$/gim;
	go.lastIndex = i;
	return { sql, i, end: Math.min(next, go.exec(sql)?.index ?? sql.length) };
};

/** Where each action of `clause` starts: at its start, and past each comma outside
    parentheses, up to its `;` or its end. */
const actionStarts = ({ sql, i, end }: Clause): number[] => {
	const starts = [i];
	let depth = 0;
	for (let k = i; k < end && sql.charAt(k) !== ";"; k += 1) {
		const c = sql.charAt(k);
		if (c === "(") depth += 1;
		else if (c === ")") depth -= 1;
		else if (c === "," && depth === 0) starts.push(k + 1);
	}
	return starts;
};

/** The ALTER TABLE actions of `code` that name a column without COLUMN. */
const bareActions = (code: string): Destructive[] => {
	const clauses = [...code.matchAll(ALTER_TABLE)];
	return clauses.flatMap((m, k) => {
		const clause = clauseFrom({
			sql: code,
			i: m.index + m[0].length,
			next: clauses[k + 1]?.index ?? code.length,
		});
		return actionStarts(clause).flatMap((start) => {
			const rest = code.slice(start);
			const found = BARE_ACTIONS.find(([, pattern]) => pattern.test(rest));
			if (found === undefined) return [];
			const at = start + (rest.length - rest.trimStart().length);
			return [{ line: lineAt({ sql: code, i: at }), kind: found[0] }];
		});
	});
};

/** Every destructive statement of `code` before the line `down` starts (none: all),
    in line order. */
const destructiveIn = (
	code: string,
	down: LineComment | undefined,
): Destructive[] =>
	KINDS.flatMap(([kind, pattern]) =>
		[...code.matchAll(pattern)].map((m) => ({
			line: lineAt({ sql: code, i: m.index }),
			kind,
		})),
	)
		.concat(bareActions(code))
		.filter((d) => down === undefined || d.line < down.line)
		.sort((a, b) => a.line - b.line);

const keyOf = (d: Destructive): string => `${d.line} ${d.kind}`;

/** The statements every reading finds, each as often as the reading that finds it
    most often, in line order. */
const unionOf = (readings: readonly Destructive[][]): Destructive[] => {
	if (readings.length === 1) return readings[0] ?? [];
	const most = new Map<string, Destructive[]>();
	for (const found of readings) {
		const groups = new Map<string, Destructive[]>();
		for (const d of found)
			groups.set(keyOf(d), [...(groups.get(keyOf(d)) ?? []), d]);
		for (const [key, group] of groups)
			if (group.length > (most.get(key)?.length ?? 0)) most.set(key, group);
	}
	return [...most.values()].flat().sort((a, b) => a.line - b.line);
};

/** Text only MySQL reads otherwise: a backslash before a quote, a `#` comment, or a
    `/*!` body. */
const MYSQL_FORMS = ["\\'", "#", "/*!"];

/** The line comments every reading in `readings` reads as one, in text order. */
const agreedComments = (readings: readonly Stripped[]): LineComment[] => {
	const [first, ...rest] = readings;
	return (first?.comments ?? []).filter((c) =>
		rest.every((s) => s.comments.some((o) => o.start === c.start)),
	);
};

/** What `odin migrations` reads in one SQL migration's text. With a MySQL form in it
    (MYSQL_FORMS) it is read both ways, standard SQL and MySQL. Only the readings that
    reach the end count (all of them when none does): their destructive statements
    are joined, a marker counts only when it is a comment in every one of them (the
    earliest such Down line cuts off), and it is unterminated only when no reading
    reaches the end. */
export const readSql = (sql: string): SqlRead => {
	const readAs = (dialect: Dialect) =>
		strip({ sql, reading: { depth: 0, dialect } });
	const standard = readAs({ mysql: false });
	const readings = MYSQL_FORMS.some((form) => sql.includes(form))
		? [standard, readAs({ mysql: true })]
		: [standard];
	const closing = readings.filter((s) => !s.unterminated);
	const counted = closing.length > 0 ? closing : readings;
	const comments = agreedComments(counted);
	const down = comments.find((c) => DOWN_SECTION.test(c.text));
	const found = (part: (s: Stripped) => string) =>
		unionOf(counted.map((s) => destructiveIn(part(s), down)));
	return {
		destructive: found((s) => s.code),
		functionBodyDdl: found((s) => s.routines),
		quotedBodies: [...new Set(counted.flatMap((s) => s.quotedBodies))]
			.filter((line) => down === undefined || line < down.line)
			.sort((a, b) => a - b),
		contractStep: comments.some((c) => CONTRACT_STEP.test(c.text)),
		downSection: down !== undefined,
		unterminated: readings.every((s) => s.unterminated),
	};
};

const DOWN_EXPORTS: readonly RegExp[] = [
	/\bexport\s+(?:async\s+)?function\s*\*?\s*down\b/,
	/\bexport\s+(?:const|let|var)\s+down\b/,
	/\bexport\s*\{[^}]*\bdown\b[^}]*\}/,
	/\bexports\.down\s*=/,
	/\bmodule\.exports\s*=\s*\{[\s\S]*\bdown\b/,
	/\bexport\s+default\s*\{[\s\S]*\bdown\b/,
	/\bexport\s+(?:default\s+)?class\b[\s\S]*\bdown\s*\(/,
];

/** True when the JS/TS migration `text` exports a `down`, its comments left out. */
export const downExport = (text: string): boolean => {
	const code = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, "");
	return DOWN_EXPORTS.some((pattern) => pattern.test(code));
};
