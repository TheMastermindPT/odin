// migrations.ts: `odin migrations --base <rev> --head <rev>` (W4h C): expand-contract and
// rollback checks on the migrations a range changes, as a judging command. It reads them
// through git only (`git diff`, `git show` at head, git-rev.ts) and never runs SQL or code.
//
// The range is the one `odin evidence` reads (evidence-range.ts): `mergeBase..head`. A
// migration is a path source-vocab.mjs isMigration names, added, edited or deleted in the
// range (no renames: a rename is a deletion and an addition); a down file (`*.down.sql`,
// `down.sql`) is a rollback, not a migration of its own, and JSON or Markdown beside
// them is left out. An edited or deleted migration is a doubt of its own ("existing
// migration edited" / "deleted"); an added or edited one is read at head. Each SQL
// migration is read by migration-sql.ts:
//   destructive   DROP TABLE, DROP COLUMN, RENAME COLUMN, RENAME TO, ALTER COLUMN ...
//                 TYPE, SET NOT NULL, DROP CONSTRAINT (with or without COLUMN, in a
//                 dollar-quoted body too); a `-- odin: contract-step:
//                 <reason>` line comment marks the file as a contract step
//   rollback      a sibling down file at head, a `-- +goose Down` or `-- +migrate Down`
//                 section, or (JS/TS) an exported `down`
// A JS/TS migration is read for its rollback only, so its body is "not checked", as is
// any other migration (a Python one, say); a SQL file with a
// string or comment left open is "not read to the end", and a '...' DO or function body
// holding DDL is "body not read to the end": none is ever clean.
//
// Verdict, with `.odin/config.json` `maturity: production` at the stricter of the
// merge-base and the head (policy-at.ts; never the working tree's), `data.maturity` the
// level used and the diagnostics naming both ends when they differ:
//   changes-required, exit 1   a destructive statement in a file without the marker
//   uncertain, exit 0          no rollback found, or a migration not fully checked
//   acceptable, exit 0         otherwise
// Below production every finding is information: acceptable, exit 0. A range that lowers
// maturity is uncertain at least, and says so first in findings and in diagnostics.
// Findings name `file:line` and the statement kind, never SQL text.

import {
	MATURITY_LEVELS,
	type Maturity,
} from "../skills/_shared/odin-config.mjs";
import {
	extOf,
	isMigration,
	JS_CODE_EXTS,
} from "../skills/_shared/source-vocab.mjs";
import { type Command, type CommandResult, schema } from "./contract.ts";
import { rangeEndsOfCall } from "./evidence-range.ts";
import { changedPaths, textBlobAt } from "./git-rev.ts";
import {
	type Destructive,
	downExport,
	readSql,
	type SqlRead,
} from "./migration-sql.ts";
import { trackedFiles } from "./packet-impact.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import { maturityAt } from "./policy-at.ts";

const USAGE = "odin migrations --base <rev> --head <rev>";

type Rollback = "down file" | "down section" | "down export";

type MigrationRow = {
	readonly path: RepoPath;
	readonly destructive: readonly Destructive[];
	readonly contract_step: boolean;
	readonly rollback: Rollback | null;
};

/** What `odin migrations` found in a range, before the maturity judges it. */
export type MigrationReport = {
	readonly migrations: readonly MigrationRow[];
	/** The migrations the range adds, edits or deletes, read or not. */
	readonly changed: number;
	/** Each finding, in path order: `<what>: <file>[:<line> <kind>]`. */
	readonly findings: readonly string[];
	/** Destructive statements in files without the contract-step marker. */
	readonly unmarked: number;
	/** Findings that leave the check unsure: no rollback, not checked, not read, an
	    existing migration edited or deleted. */
	readonly doubts: number;
};

const DOWN_FILE = /(^|\/)(?:[^/]*\.)?down\.sql$/i;
const LEFT_OUT = new Set(["json", "md"]);

const isChecked = (path: RepoPath): boolean =>
	isMigration(path) && !DOWN_FILE.test(path) && !LEFT_OUT.has(extOf(path));

/** The range a report reads: `from..to` in the repository at `root`. */
type Span = { readonly root: AbsPath; readonly from: Rev; readonly to: Rev };

/** One changed migration's path and its text at the range head. */
type Blob = { readonly path: RepoPath; readonly text: string };

/** How the range changed a migration: git's diff-filter letter (T, a type change, is
    an edit). */
type Change = "A" | "M" | "T" | "D";

/** The doubt an edit to or deletion of an existing migration is. */
const EXISTING: { readonly [c in Exclude<Change, "A">]: string } = {
	M: "existing migration edited",
	T: "existing migration edited",
	D: "existing migration deleted",
};

/** The migrations the span adds, edits or deletes, in path order. */
const changedMigrations = (
	span: Span,
): { readonly path: RepoPath; readonly change: Change }[] =>
	(["A", "M", "T", "D"] as const)
		.flatMap((change) =>
			changedPaths(span.root, span, change)
				.filter(isChecked)
				.map((path) => ({ path, change })),
		)
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** The down files that would roll `path` back: `<stem>.down.sql` and `down.sql`. */
const downFilesOf = (path: RepoPath): RepoPath[] => {
	const slash = path.lastIndexOf("/");
	const dir = path.slice(0, slash + 1);
	const stem = path.slice(slash + 1).replace(/(?:\.up)?\.sql$/i, "");
	return [`${dir}${stem}.down.sql`, `${dir}down.sql`];
};

type Read = { readonly row: MigrationRow; readonly findings: string[] };

/** The doubt DDL inside a function or procedure body is (migration-sql.ts). */
const ROUTINE_DDL = "function body holds DDL";

/** The doubt a '...' DO or function body holding DDL is: it is never read as SQL
    (migration-sql.ts). */
const QUOTED_BODY = "body not read to the end";

const sqlRollback = (
	{ path }: Blob,
	read: SqlRead,
	tracked: ReadonlySet<RepoPath>,
): Rollback | null => {
	if (downFilesOf(path).some((p) => tracked.has(p))) return "down file";
	return read.downSection ? "down section" : null;
};

const sqlFindings = (
	{ path }: Blob,
	read: SqlRead,
	rollback: Rollback | null,
): string[] => {
	const what = read.contractStep
		? "contract step"
		: "destructive without a contract step";
	return [
		...read.destructive.map((d) => `${what}: ${path}:${d.line} ${d.kind}`),
		...read.functionBodyDdl.map(
			(d) => `${ROUTINE_DDL}: ${path}:${d.line} ${d.kind}`,
		),
		...read.quotedBodies.map((line) => `${QUOTED_BODY}: ${path}:${line}`),
		...(read.unterminated
			? [`not read to the end (an unclosed string or comment): ${path}`]
			: []),
		...(rollback === null ? [`no rollback found: ${path}`] : []),
	];
};

const sqlRow = (blob: Blob, tracked: ReadonlySet<RepoPath>): Read => {
	const read = readSql(blob.text);
	const rollback = sqlRollback(blob, read, tracked);
	return {
		row: {
			path: blob.path,
			destructive: read.destructive,
			contract_step: read.contractStep,
			rollback,
		},
		findings: sqlFindings(blob, read, rollback),
	};
};

/** A JS/TS migration: its body is never read for destructive calls ("not checked"),
    only for an exported `down`. */
const codeRow = ({ path, text }: Blob): Read => {
	const rollback = downExport(text) ? "down export" : null;
	return {
		row: { path, destructive: [], contract_step: false, rollback },
		findings: [
			`not checked: ${path}`,
			...(rollback === null ? [`no rollback found: ${path}`] : []),
		],
	};
};

const DOUBT =
	/^(?:no rollback found|not checked|not read to the end|existing migration (?:edited|deleted)|function body holds DDL|body not read to the end)/;

/** The reader of a migration with extension `ext`, or null when none reads it. */
const readerOf = (
	ext: string,
): ((blob: Blob, tracked: ReadonlySet<RepoPath>) => Read) | null => {
	if (ext === "sql") return sqlRow;
	return JS_CODE_EXTS.includes(ext) ? codeRow : null;
};

/** One migration there at head, read: a row and its findings, or "not checked" when
    no reader reads it or it is not a text file (git-rev.ts textBlobAt). */
const readAt = (
	span: Span,
	path: RepoPath,
	tracked: ReadonlySet<RepoPath>,
): { readonly row?: MigrationRow; readonly findings: string[] } => {
	const reader = readerOf(extOf(path));
	const text =
		reader === null
			? null
			: textBlobAt({ root: span.root, rev: span.to, path });
	if (reader === null || text === null)
		return { findings: [`not checked: ${path}`] };
	return reader({ path, text }, tracked);
};

/** The migrations `span` changes, each there at its head read at it. */
export const migrationReport = (span: Span): MigrationReport => {
	const changes = changedMigrations(span);
	const tracked = new Set(
		changes.length > 0 ? trackedFiles(span.root, span.to) : [],
	);
	const reads = changes.map(({ path, change }) => {
		if (change === "D") return { findings: [`${EXISTING.D}: ${path}`] };
		const read = readAt(span, path, tracked);
		if (change === "A") return read;
		const edited = `${EXISTING[change]}: ${path}`;
		return { ...read, findings: [edited, ...read.findings] };
	});
	const findings = reads.flatMap((r) => r.findings);
	const migrations = reads.flatMap((r) => (r.row === undefined ? [] : [r.row]));
	return {
		migrations,
		changed: changes.length,
		findings,
		unmarked: migrations
			.filter((m) => !m.contract_step)
			.reduce((n, m) => n + m.destructive.length, 0),
		doubts: findings.filter((f) => DOUBT.test(f)).length,
	};
};

export type MigrationVerdict = "acceptable" | "uncertain" | "changes-required";

/** The verdict `maturity` gives `report`: only production can fail or doubt it. */
export const migrationVerdict = (
	report: MigrationReport,
	maturity: Maturity,
): MigrationVerdict => {
	if (maturity !== "production") return "acceptable";
	if (report.unmarked > 0) return "changes-required";
	return report.doubts > 0 ? "uncertain" : "acceptable";
};

/** What keeps a production range from passing, as one phrase; null when nothing. */
export const migrationWhy = (report: MigrationReport): string | null => {
	if (report.unmarked > 0)
		return `${report.unmarked} destructive without a contract step`;
	if (report.doubts > 0) return `${report.doubts} to check by hand`;
	return null;
};

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

/** What a report found that does not block it, as one phrase (`information only: 1
    destructive statement (drop table) in <file>`); null when it found nothing. */
export const migrationInfo = (report: MigrationReport): string | null => {
	const found = report.migrations.flatMap((m) =>
		m.destructive.map((d) => ({ path: m.path, kind: d.kind.toLowerCase() })),
	);
	const unique = (values: readonly string[]) => [...new Set(values)].join(", ");
	const parts = [
		...(found.length > 0
			? [
					`${plural(found.length, "destructive statement")} (${unique(found.map((f) => f.kind))}) in ${unique(found.map((f) => f.path))}`,
				]
			: []),
		...(report.doubts > 0 ? [`${report.doubts} to check by hand`] : []),
	];
	return parts.length === 0 ? null : `information only: ${parts.join("; ")}`;
};

const summaryOf = (report: MigrationReport, maturity: Maturity): string => {
	if (report.changed === 0) return "migrations: no migration changed";
	const head = `migrations: ${report.changed} changed (maturity ${maturity})`;
	if (report.findings.length === 0) return `${head}; no finding`;
	const why = migrationWhy(report) ?? `${report.findings.length} finding(s)`;
	return maturity === "production"
		? `${head}; ${why}`
		: `${head}; ${report.findings.length} finding(s), information only below production`;
};

const DATA_SCHEMA = schema.object({
	base: schema.string(),
	head: schema.string(),
	merge_base: schema.string(),
	maturity: schema.oneOfValues(MATURITY_LEVELS),
	migrations: schema.array(
		schema.object(
			{
				path: schema.string(),
				destructive: schema.array(
					schema.object({ line: schema.integer(), kind: schema.string() }, [
						"line",
						"kind",
					]),
				),
				contract_step: schema.boolean(),
				rollback: schema.oneOf(
					schema.oneOfValues(["down file", "down section", "down export"]),
					schema.null(),
				),
			},
			["path", "destructive", "contract_step", "rollback"],
		),
	),
	findings: schema.array(schema.string()),
});

const EXIT = {
	acceptable: 0,
	uncertain: 0,
	"changes-required": 1,
} as const satisfies { readonly [v in MigrationVerdict]: number };

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const range = rangeEndsOfCall(args, cwd);
	const { maturity, lowered, note } = maturityAt(range.root, range);
	const report = migrationReport({
		root: range.root,
		from: range.mergeBase,
		to: range.head,
	});
	const judged = migrationVerdict(report, maturity);
	const verdict =
		lowered !== null && judged === "acceptable" ? "uncertain" : judged;
	const drop = lowered === null ? [] : [lowered];
	const summary = summaryOf(report, maturity);
	return {
		status: "ok",
		exitCode: EXIT[verdict],
		verdict,
		summary: lowered === null ? summary : `${summary}; ${lowered}`,
		data: {
			base: range.base,
			head: range.head,
			merge_base: range.mergeBase,
			maturity,
			migrations: report.migrations,
			findings: [...drop, ...report.findings],
		},
		diagnostics: note === null ? [] : [note],
	};
};

export const migrationsCommand: Command = {
	name: "migrations",
	summary:
		"Check the migrations mergeBase..head adds, edits, deletes, or type-changes for destructive DDL (SQL including $$ bodies; non-SQL and unreadable files report not checked) and a rollback path, read through git and never run; judged at the stricter of base and head maturity (blocking at production).",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
