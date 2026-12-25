// proof-show.ts: `odin proof show [--feature <name>] [--slice <id>]`, the reader of the
// proof record (proof-log.ts). It reads every `*.jsonl` shard of
// `<git-common-dir>/odin/proof/` and prints one row per (feature, slice, behaviour): the
// newest red or pin line naming it wins, by line number inside a shard (never `at`), by
// `at` then file name across shards. A test named by no contract ID is its own
// `unmapped <test>` row, always unsure.
//
// Each test's state comes from its own bucket, unless the run as a whole cannot be
// trusted: a broken line is `broken (<summary>)`, an uncertain one `unsure (uncertain)`,
// one written with an unknown odin version `unsure (odin version unknown)`. A red line's
// `failed`/`failed-import` test is proven, `unavailable` unsure, any other bucket
// `not-red (<bucket>)`; a pin's `passed` test is proven, any other `not-green
// (<bucket>)`. Two tests of one behaviour in a line: the worst wins (broken > unsure >
// not-red/not-green > proven).
//
// A red line with `green_half` (proof-log.ts) was judged by both halves, test by test: a
// red test is proven only when it passed on the commit too (two-sided word `red`), is
// `not-green (<why>)` when it did not and `unsure (<why>)` when nobody can tell, whatever
// the other tests of the line did. Only there is a `mixed` test red, by its `red_cases`
// (table-cases.ts), which the row then names; one that is not says why (`not-red (mixed:
// ...)`). A line without `green_half` is older and keeps its meaning: proven by its red alone, its row then green when the shadow said `red`, owed with none, unsure
// otherwise.
//
// Empty lines separate records (each is written as `\n<json>\n`) and are skipped;
// line numbers count every line of the file.
//
// Exit 0 only when every row is proven, every red row green and nothing unmapped; exit 1
// for any other row, a filter matching nothing (`proof: none recorded for <filter>`) or
// no `proof/` folder yet (`proof: none recorded`). Broken (exit 2, data null, the rows
// in diagnostics): an unreadable or newer-schema line (every row of its shard unsure),
// a `proof/` that is not a readable folder (also under a plain-file `odin`), a folder or
// shard that is a link, a shard that cannot be read. A torn line stays unsure until a
// person repairs the shard file: the writer never rewrites a line. None of these reads `none recorded`
// (degrade-distinguishes-broken).
//
// `odin next` and `odin accept` read the same shards through readShards (proof-read.ts),
// where a torn line asks for the proof again instead of a repair.
//
// Importable: proofCommand, showProof (with a reader seam for tests), readShards,
// runState, testState, PROVEN, ProofRecord, Shard.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseCall } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { runGit } from "./git.ts";
import { factOf } from "./green-half.ts";
import type { AbsPath } from "./packet-types.ts";
import {
	type Cases,
	casesSaid,
	isRedInCases,
	mixedState,
} from "./table-cases.ts";
import type { WholeRun } from "./whole-run.ts";

const USAGE = "odin proof show [--feature <name>] [--slice <id>]";
const SCHEMA = 1;

/** How shards are read: a seam, since Node cannot take a Windows share lock. */
type Io = { readonly readFile: (path: string) => string };
const DISK: Io = { readFile: (path) => readFileSync(path, "utf-8") };

type TestRecord = {
	readonly id: string;
	readonly behaviour: string;
	readonly bucket: string | null;
	readonly two_sided: string | null;
	readonly two_sided_why: string | null;
} & Cases;

export type ProofRecord = {
	readonly odin: string;
	readonly at: string;
	readonly kind: "red" | "pin" | "preflight";
	readonly verdict: string;
	readonly summary: string;
	readonly feature: string | null;
	readonly slice: string | null;
	readonly commit: string;
	readonly base?: string | null;
	/** The contract the run was for (test-contract.mjs contractHash); absent on a line
	    from before it was kept, null when it could not be told. */
	readonly contract?: string | null;
	readonly tests: readonly TestRecord[];
	/** What a re-proof that names no test ran; absent on a line from before it was kept. */
	readonly whole?: WholeRun;
	/** The worst green half of a red run (green-half.ts), null when nothing was red; absent
	    on a pin, a broken run and a line from before both halves were asked for. */
	readonly green_half?: string | null;
	/** What the developer must know of each file inside `src` that the run overlaid as test
	    support (src-support.mjs); absent when it overlaid none. */
	readonly support_notes?: readonly string[];
	/** A preflight line's counts (proof-log.ts preflightOf); null on any other. */
	readonly preflight?: {
		readonly findings: number;
		readonly unchecked: number;
		/** The tests that owe a green run on the candidate; absent on a line from before
		    it was kept. */
		readonly unread?: readonly string[];
	} | null;
};

/** A line of a shard that is no record: its text, where it is and why. */
type BadLine = {
	readonly no: number;
	readonly text: string;
	readonly why: string;
};

/** One shard as read: its good lines in order, the line number of each, its bad lines,
    and why the first one is bad. */
export type Shard = {
	readonly file: string;
	readonly lines: readonly ProofRecord[];
	readonly numbers: readonly number[];
	readonly badLines: readonly BadLine[];
	readonly bad: string | null;
};

/** A shard that could not be read at all, and why. */
type Lost = { readonly file: string; readonly why: string };

type Filter = { readonly feature?: string; readonly slice?: string };

const isText = (v: unknown): v is string => typeof v === "string";
const isTextOrNull = (v: unknown): boolean => v === null || isText(v);
const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const isCases = (v: unknown): boolean =>
	v === undefined ||
	(Array.isArray(v) &&
		v.every((c) => isObject(c) && isText(c.id) && isTextOrNull(c.reason)));

const TEST_CHECKS: readonly ((t: Record<string, unknown>) => boolean)[] = [
	(t) => isText(t.id) && isText(t.behaviour),
	(t) => isTextOrNull(t.bucket) && isTextOrNull(t.mixed_why ?? null),
	(t) => isCases(t.red_cases) && isCases(t.unsure_cases),
	(t) => isTextOrNull(t.two_sided) && isTextOrNull(t.two_sided_why),
];

const isWhole = (v: unknown): boolean =>
	v === undefined ||
	(isObject(v) && isTextOrNull(v.language) && isTextOrNull(v.runner));

const RECORD_CHECKS: readonly ((r: Record<string, unknown>) => boolean)[] = [
	(r) => isText(r.odin) && isText(r.verdict) && isText(r.summary),
	(r) => isText(r.at) && !Number.isNaN(Date.parse(r.at)),
	(r) => ["red", "pin", "preflight"].includes(r.kind as string),
	(r) => isTextOrNull(r.feature) && isTextOrNull(r.slice),
	(r) => isText(r.commit) && isWhole(r.whole),
	(r) => isTextOrNull(r.base ?? null) && isTextOrNull(r.contract ?? null),
	(r) => isTextOrNull(r.green_half ?? null),
	({ support_notes: notes = [] }) =>
		Array.isArray(notes) && notes.every(isText),
	(r) =>
		Array.isArray(r.tests) &&
		r.tests.every((t) => isObject(t) && TEST_CHECKS.every((c) => c(t))),
];

/** The record `text` holds, or why it is no schema-1 record. */
const parseLine = (
	text: string,
): { record: ProofRecord } | { newer: number } | null => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isObject(value)) return null;
	const { schema: version } = value;
	if (typeof version === "number" && version > SCHEMA)
		return { newer: version };
	if (version !== SCHEMA || !RECORD_CHECKS.every((c) => c(value))) return null;
	return { record: value as unknown as ProofRecord };
};

/** The shard `file`'s `text` read line by line (see the header). */
const shardOf = (file: AbsPath, text: string): Shard => {
	const parts = text.split("\n");
	if (parts.at(-1) === "") parts.pop();
	const lines: ProofRecord[] = [];
	const numbers: number[] = [];
	const badLines: BadLine[] = [];
	for (const [i, part] of parts.entries()) {
		// Each record starts with its own `\n` (proof-log.ts): an empty line is no line.
		if (part === "") continue;
		const read = parseLine(part);
		if (read !== null && "record" in read) {
			lines.push(read.record);
			numbers.push(i + 1);
		} else {
			const why =
				read === null
					? `unreadable line ${i + 1} of ${file}`
					: `schema ${read.newer} is newer than this odin`;
			badLines.push({ no: i + 1, text: part, why });
		}
	}
	return { file, lines, numbers, badLines, bad: badLines[0]?.why ?? null };
};

const codeOf = (error: unknown): string =>
	(error as NodeJS.ErrnoException).code ??
	(error instanceof Error ? error.message : String(error));

type Read =
	| { readonly none: true }
	| {
			/** Why the folder itself cannot be read. */
			readonly problems: readonly string[];
			readonly lost: readonly Lost[];
			readonly shards: readonly Shard[];
	  };

const isLink = (path: AbsPath): boolean =>
	lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** The shard `file`, or the problem reading it. */
const readShard = (file: AbsPath, io: Io): Shard | Lost => {
	if (isLink(file)) return { file, why: `${file} is a link` };
	try {
		return shardOf(file, io.readFile(file));
	} catch (error) {
		return { file, why: `cannot read ${file} (${codeOf(error)})` };
	}
};

/** True when the folder above `folder` exists but is no folder: Windows says ENOENT
    for a path under a file, so a plain-file `odin` would otherwise read as none. */
const underFile = (folder: AbsPath): boolean => {
	const parent = lstatSync(dirname(folder), { throwIfNoEntry: false });
	return parent !== undefined && !parent.isDirectory();
};

const brokenRead = (problem: string): Read => ({
	problems: [problem],
	lost: [],
	shards: [],
});

/** `none` when the proof folder does not exist yet, broken when it cannot be told
    (Linux says ENOTDIR under a plain-file `odin`, Windows ENOENT), null when it exists. */
const folderAbsence = (folder: AbsPath): Read | null => {
	try {
		if (lstatSync(folder, { throwIfNoEntry: false }) !== undefined) return null;
	} catch (error) {
		return brokenRead(`cannot read ${folder} (${codeOf(error)})`);
	}
	return underFile(folder)
		? brokenRead(`cannot read ${folder} (ENOTDIR)`)
		: { none: true };
};

/** Every shard of the proof folder `folder` (see the header). */
const readFolder = (folder: AbsPath, io: Io): Read => {
	const absent = folderAbsence(folder);
	if (absent !== null) return absent;
	if (isLink(folder)) return brokenRead(`${folder} is a link`);
	let names: string[];
	try {
		names = readdirSync(folder).filter((n) => n.endsWith(".jsonl"));
	} catch (error) {
		return brokenRead(`cannot read ${folder} (${codeOf(error)})`);
	}
	const read = names.sort().map((n) => readShard(join(folder, n), io));
	return {
		problems: [],
		lost: read.filter((s): s is Lost => "why" in s),
		shards: read.filter((s): s is Shard => !("why" in s)),
	};
};

type Rank = 0 | 1 | 2 | 3;
type TestState = { readonly rank: Rank; readonly text: string };

export const PROVEN: TestState = { rank: 3, text: "proven" };
const unsure = (why: string): TestState => ({
	rank: 1,
	text: `unsure (${why})`,
});

/** Whether the run as a whole can be trusted: the state that overrides each test's. */
export const runState = (line: ProofRecord): TestState | null => {
	if (line.verdict === "broken")
		return { rank: 0, text: `broken (${line.summary})` };
	if (line.verdict === "uncertain")
		return unsure(line.green_half ? line.summary : "uncertain");
	if (line.odin === "unknown") return unsure("odin version unknown");
	return null;
};

const bucketState = (kind: string, bucket: string | null): TestState => {
	if (bucket === null) return unsure("no bucket");
	if (kind === "pin")
		return bucket === "passed"
			? PROVEN
			: { rank: 2, text: `not-green (${bucket})` };
	if (bucket === "failed" || bucket === "failed-import") return PROVEN;
	if (bucket === "unavailable") return unsure("unavailable");
	return { rank: 2, text: `not-red (${bucket})` };
};

/** The state of a red, by the run at the base alone: a `mixed` one is proven by its red
    cases where they count, else it says which cases were red, why they do not count and
    what the commit says (table-cases.ts). */
const redState = (test: TestRecord): TestState => {
	if (test.bucket !== "mixed") return bucketState("red", test.bucket);
	if (isRedInCases(test)) return PROVEN;
	const isGreen = test.two_sided === "red";
	const why = test.two_sided_why;
	const onCommit = why === null ? null : factOf(why);
	return { rank: 2, text: mixedState(test, { isGreen, onCommit }) };
};

/** The state of a test judged by both halves (see the header). */
const bothState = (test: TestRecord): TestState => {
	const red = redState(test);
	const isOpen = red !== PROVEN && test.bucket === "mixed";
	if (isOpen || test.two_sided === "red") return red;
	if (red !== PROVEN && test.two_sided === null) return red;
	const why = test.two_sided_why ?? "its run on the commit is not told";
	return test.two_sided === "broken"
		? { rank: 2, text: `not-green (${why})` }
		: unsure(why);
};

export const testState = (line: ProofRecord, test: TestRecord): TestState => {
	// What makes such a run uncertain is told of each test it is about.
	const isBoth = Boolean(line.green_half) && line.verdict !== "broken";
	const run = runState(isBoth ? { ...line, verdict: "acceptable" } : line);
	return run ?? (isBoth ? bothState(test) : oneState(line, test));
};

/** The state of a test of a line that asked for no second half: a pin's, a red's from
    before that rule, or one of a run where no test had a red case. */
const oneState = ({ kind }: ProofRecord, test: TestRecord): TestState => {
	const { bucket, mixed_why: why } = test;
	return kind === "red" && bucket === "mixed" && why !== undefined
		? redState(test)
		: bucketState(kind, bucket);
};

type Green = { readonly rank: 0 | 1 | 2; readonly text: string };

const greenOf = (test: TestRecord): Green => {
	if (test.two_sided === "red") return { rank: 2, text: "green" };
	if (test.two_sided === null) return { rank: 1, text: "owed" };
	const why = test.two_sided_why === null ? "" : `: ${test.two_sided_why}`;
	return { rank: 0, text: `unsure (two-sided ${test.two_sided}${why})` };
};

const worst = <T extends { readonly rank: number }>(all: readonly T[]): T =>
	all.reduce((a, b) => (b.rank < a.rank ? b : a));

type Key = {
	readonly feature: string | null;
	readonly slice: string | null;
	readonly behaviour: string;
	readonly test: string | null;
};

const keyText = ({ feature, slice, behaviour, test }: Key): string =>
	[
		feature ?? "-",
		slice ?? "-",
		behaviour === "unmapped" ? `unmapped ${test}` : behaviour,
	].join(" ");

const keysOf = (line: ProofRecord): Key[] =>
	line.tests.map((t) => ({
		feature: line.feature,
		slice: line.slice,
		behaviour: t.behaviour,
		test: t.behaviour === "unmapped" ? t.id : null,
	}));

type Winner = {
	readonly key: Key;
	readonly line: ProofRecord;
	readonly file: string;
};

const newer = (a: Winner, b: Winner): boolean => {
	const [at, bt] = [Date.parse(a.line.at), Date.parse(b.line.at)];
	return at !== bt ? at > bt : a.file > b.file;
};

/** The last line of `shard` naming each row key: line order, never `at`. */
const shardWinners = (shard: Shard): Map<string, Winner> => {
	const own = new Map<string, Winner>();
	const judged = shard.lines.filter((l) => l.kind !== "preflight");
	for (const line of judged)
		for (const key of keysOf(line))
			own.set(keyText(key), { key, line, file: shard.file });
	return own;
};

/** The winning line per row key (see the header), and the keys of each bad shard. */
const winners = (shards: readonly Shard[]) => {
	const won = new Map<string, Winner>();
	const tainted = new Map<string, string>();
	for (const shard of shards)
		for (const [text, w] of shardWinners(shard)) {
			const seen = won.get(text);
			if (seen === undefined || newer(w, seen)) won.set(text, w);
			if (shard.bad !== null) tainted.set(text, tainted.get(text) ?? shard.bad);
		}
	return { won, tainted };
};

type Row = Key & {
	readonly kind: string;
	readonly state: string;
	readonly green: string | null;
	readonly commit: string;
	/** The red cases of a proven red that some cases only made (table-cases.ts). */
	readonly cases?: string;
	readonly ok: boolean;
	readonly rank: Rank;
	readonly text: string;
};

const testsOf = ({ key, line }: Winner): TestRecord[] =>
	line.tests.filter(
		(t) =>
			t.behaviour === key.behaviour && (key.test === null || t.id === key.test),
	);

/** The red cases of the tests of a proven row, no field when no table made its red. */
const rowCases = (tests: readonly TestRecord[]): Pick<Row, "cases"> => {
	const said = tests.flatMap((t) => casesSaid(t) ?? []);
	return said.length === 0 ? {} : { cases: said.join("; ") };
};

const orNothing = (before: string, text: string | null | undefined): string =>
	text ? `${before}${text}` : "";

/** The row of the winning line `w`, unsure with `taint` when its shard is bad. */
const rowOf = (w: Winner, taint: string | undefined): Row => {
	const { key, line } = w;
	const tests = testsOf(w);
	const state =
		taint !== undefined
			? unsure(taint)
			: key.behaviour === "unmapped"
				? { rank: 1 as const, text: "unsure" }
				: worst(tests.map((t) => testState(line, t)));
	const proven = state.rank === 3;
	const green =
		proven && line.kind === "red" ? worst(tests.map(greenOf)).text : null;
	const head = proven
		? `${line.kind} proven at ${line.commit.slice(0, 12)}`
		: state.text;
	const told = proven ? rowCases(tests) : {};
	return {
		...key,
		...told,
		kind: line.kind,
		state: state.text,
		green,
		commit: line.commit,
		ok: proven && (green === null || green === "green"),
		rank: state.rank,
		text: `${keyText(key)}: ${head}${orNothing("; green ", green)}${orNothing("; ", told.cases)}`,
	};
};

const matches = (row: Key, filter: Filter): boolean =>
	(filter.feature === undefined || row.feature === filter.feature) &&
	(filter.slice === undefined || row.slice === filter.slice);

const ORDER = new Intl.Collator("en", { numeric: true });

const rowsOf = (shards: readonly Shard[], filter: Filter): Row[] => {
	const { won, tainted } = winners(shards);
	return [...won]
		.map(([text, w]) => rowOf(w, tainted.get(text)))
		.filter((row) => matches(row, filter))
		.sort((a, b) => ORDER.compare(keyText(a), keyText(b)));
};

const filterText = (filter: Filter): string =>
	[
		...(filter.feature === undefined ? [] : [`--feature ${filter.feature}`]),
		...(filter.slice === undefined ? [] : [`--slice ${filter.slice}`]),
	].join(" ");

const noneRecorded = (filter: Filter, files: readonly string[]) => {
	const scope = filterText(filter);
	return {
		status: "ok" as const,
		exitCode: 1 as const,
		verdict: "uncertain" as const,
		summary: `proof: none recorded${scope === "" ? "" : ` for ${scope}`}`,
		data: { files: [...files], rows: [], lines: [] },
	};
};

const verdictOf = (rows: readonly Row[]) => {
	if (rows.every((r) => r.ok))
		return { verdict: "acceptable" as const, exitCode: 0 as const };
	return rows.some((r) => r.rank === 2)
		? { verdict: "changes-required" as const, exitCode: 1 as const }
		: { verdict: "uncertain" as const, exitCode: 1 as const };
};

const publicRow = ({ ok: _ok, rank: _rank, ...row }: Row) => row;

/** The envelope result of a read: broken, none recorded, or the rows. */
const resultOf = (read: Read, filter: Filter): CommandResult => {
	if ("none" in read) return noneRecorded(filter, []);
	const rows = rowsOf(read.shards, filter);
	const bad = read.shards.flatMap((s) => (s.bad === null ? [] : [s.bad]));
	const problems = [...read.problems, ...read.lost.map((l) => l.why), ...bad];
	const [first] = problems;
	if (first !== undefined)
		return {
			status: "broken",
			summary: first,
			diagnostics: [...problems, ...rows.map((r) => r.text)],
		};
	const files = read.shards.map((s) => s.file);
	if (rows.length === 0) return noneRecorded(filter, files);
	const proven = rows.filter((r) => r.ok).length;
	return {
		status: "ok",
		...verdictOf(rows),
		summary: `proof: ${rows.length} row(s), ${proven} proven and green`,
		data: { files, rows: rows.map(publicRow), lines: rows.map((r) => r.text) },
	};
};

/** The git common dir of `cwd`; throws outside a repository. */
const commonDirOf = (cwd: string): string => {
	const run = runGit(cwd, [
		"--no-optional-locks",
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (!run.ok) throw new Error(`not a git repository: ${cwd}`);
	return run.stdout.trim();
};

const parse = (args: readonly string[]): Filter => {
	const { values, positionals } = parseCall(args, {
		feature: { type: "string" },
		slice: { type: "string" },
	});
	if (positionals.length !== 1 || positionals[0] !== "show")
		throw new UsageError(
			positionals.length === 0
				? "missing subcommand: show"
				: `unknown subcommand: ${positionals.join(" ")}`,
		);
	return {
		...(values.feature === undefined ? {} : { feature: values.feature }),
		...(values.slice === undefined ? {} : { slice: values.slice }),
	};
};

/** The proof folder of `cwd` as read, and its rows (unfiltered), for proof-read.ts. */
export const readShards = (cwd: string) => {
	const read = readFolder(proofFolderOf(cwd), DISK);
	return "none" in read
		? { problems: [], lost: [], shards: [], rows: [] }
		: { ...read, rows: rowsOf(read.shards, {}).map(publicRow) };
};

const proofFolderOf = (cwd: string): string =>
	join(commonDirOf(cwd), "odin", "proof");

/** `odin proof show` in `cwd`, its shards read through `io`. */
export const showProof = (
	cwd: string,
	args: readonly string[],
	io: Io = DISK,
): CommandResult => {
	const filter = parse(args);
	return resultOf(readFolder(proofFolderOf(cwd), io), filter);
};

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());
const LIST = schema.array(schema.string());

/** The fields of every row; `cases` only on a proven red that some cases only made. */
const ROW = {
	feature: TEXT_OR_NULL,
	slice: TEXT_OR_NULL,
	behaviour: schema.string(),
	test: TEXT_OR_NULL,
	kind: schema.oneOfValues(["red", "pin"]),
	state: schema.string(),
	green: TEXT_OR_NULL,
	commit: schema.string(),
	text: schema.string(),
};

const DATA_SCHEMA = schema.object({
	files: LIST,
	rows: schema.array(
		schema.object({ ...ROW, cases: schema.string() }, Object.keys(ROW)),
	),
	lines: LIST,
});

export const proofCommand: Command = {
	name: "proof",
	summary:
		"Show the proof record: per behaviour, the newest red or pin proof and its green. A torn line stays unsure until a person repairs the shard file.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => showProof(cwd, args),
};
