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
// not-red/not-green > proven). A proven red row is green when its two-sided word is
// `red`, owed with none, unsure otherwise.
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
// readProof gives `odin next` and `odin accept` the same rows unfiltered, the preflight
// lines and the newest run of one planned call (newest by the same order), or every
// problem when anything cannot be read.
//
// Importable: proofCommand, showProof (with a reader seam for tests), readProof.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseCall } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { runGit } from "./git.ts";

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
};

type ProofRecord = {
	readonly odin: string;
	readonly at: string;
	readonly kind: "red" | "pin" | "preflight";
	readonly verdict: string;
	readonly summary: string;
	readonly feature: string | null;
	readonly slice: string | null;
	readonly commit: string;
	readonly base?: string | null;
	readonly tests: readonly TestRecord[];
	/** A preflight line's counts (proof-log.ts preflightOf); null on any other. */
	readonly preflight?: {
		readonly findings: number;
		readonly unchecked: number;
	} | null;
};

/** One shard as read: its good lines in order, the line number of each, and why its
    first bad line is bad. */
type Shard = {
	readonly file: string;
	readonly lines: readonly ProofRecord[];
	readonly numbers: readonly number[];
	readonly bad: string | null;
};

type Filter = { readonly feature?: string; readonly slice?: string };

const isText = (v: unknown): v is string => typeof v === "string";
const isTextOrNull = (v: unknown): boolean => v === null || isText(v);
const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const TEST_CHECKS: readonly ((t: Record<string, unknown>) => boolean)[] = [
	(t) => isText(t.id) && isText(t.behaviour),
	(t) => isTextOrNull(t.bucket),
	(t) => isTextOrNull(t.two_sided) && isTextOrNull(t.two_sided_why),
];

const RECORD_CHECKS: readonly ((r: Record<string, unknown>) => boolean)[] = [
	(r) => isText(r.odin) && isText(r.verdict) && isText(r.summary),
	(r) => isText(r.at) && !Number.isNaN(Date.parse(r.at)),
	(r) => ["red", "pin", "preflight"].includes(r.kind as string),
	(r) => isTextOrNull(r.feature) && isTextOrNull(r.slice),
	(r) => isText(r.commit),
	(r) => r.base === undefined || isTextOrNull(r.base),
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
const shardOf = (file: string, text: string): Shard => {
	const parts = text.split("\n");
	if (parts.at(-1) === "") parts.pop();
	const lines: ProofRecord[] = [];
	const numbers: number[] = [];
	let bad: string | null = null;
	for (const [i, part] of parts.entries()) {
		// Each record starts with its own `\n` (proof-log.ts): an empty line is no line.
		if (part === "") continue;
		const read = parseLine(part);
		if (read !== null && "record" in read) {
			lines.push(read.record);
			numbers.push(i + 1);
		} else
			bad ??=
				read === null
					? `unreadable line ${i + 1} of ${file}`
					: `schema ${read.newer} is newer than this odin`;
	}
	return { file, lines, numbers, bad };
};

const codeOf = (error: unknown): string =>
	(error as NodeJS.ErrnoException).code ??
	(error instanceof Error ? error.message : String(error));

type Read =
	| { readonly none: true }
	| { readonly problems: readonly string[]; readonly shards: readonly Shard[] };

const isLink = (path: string): boolean =>
	lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** The shard `file`, or the problem reading it. */
const readShard = (file: string, io: Io): Shard | string => {
	if (isLink(file)) return `${file} is a link`;
	try {
		return shardOf(file, io.readFile(file));
	} catch (error) {
		return `cannot read ${file} (${codeOf(error)})`;
	}
};

/** True when the folder above `folder` exists but is no folder: Windows says ENOENT
    for a path under a file, so a plain-file `odin` would otherwise read as none. */
const underFile = (folder: string): boolean => {
	const parent = lstatSync(dirname(folder), { throwIfNoEntry: false });
	return parent !== undefined && !parent.isDirectory();
};

const brokenRead = (problem: string): Read => ({
	problems: [problem],
	shards: [],
});

/** `none` when the proof folder does not exist yet, broken when it cannot be told
    (Linux says ENOTDIR under a plain-file `odin`, Windows ENOENT), null when it exists. */
const folderAbsence = (folder: string): Read | null => {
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
const readFolder = (folder: string, io: Io): Read => {
	const absent = folderAbsence(folder);
	if (absent !== null) return absent;
	if (isLink(folder)) return { problems: [`${folder} is a link`], shards: [] };
	let names: string[];
	try {
		names = readdirSync(folder).filter((n) => n.endsWith(".jsonl"));
	} catch (error) {
		return {
			problems: [`cannot read ${folder} (${codeOf(error)})`],
			shards: [],
		};
	}
	const read = names.sort().map((n) => readShard(join(folder, n), io));
	return {
		problems: read.filter(isText),
		shards: read.filter((s): s is Shard => !isText(s)),
	};
};

type Rank = 0 | 1 | 2 | 3;
type TestState = { readonly rank: Rank; readonly text: string };

const PROVEN: TestState = { rank: 3, text: "proven" };
const unsure = (why: string): TestState => ({
	rank: 1,
	text: `unsure (${why})`,
});

/** Whether the run as a whole can be trusted: the state that overrides each test's. */
const runState = (line: ProofRecord): TestState | null => {
	if (line.verdict === "broken")
		return { rank: 0, text: `broken (${line.summary})` };
	if (line.verdict === "uncertain") return unsure("uncertain");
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

const testState = (line: ProofRecord, test: TestRecord): TestState =>
	runState(line) ?? bucketState(line.kind, test.bucket);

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
	readonly ok: boolean;
	readonly rank: Rank;
	readonly text: string;
};

const testsOf = ({ key, line }: Winner): TestRecord[] =>
	line.tests.filter(
		(t) =>
			t.behaviour === key.behaviour && (key.test === null || t.id === key.test),
	);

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
	return {
		...key,
		kind: line.kind,
		state: state.text,
		green,
		commit: line.commit,
		ok: proven && (green === null || green === "green"),
		rank: state.rank,
		text: `${keyText(key)}: ${head}${green === null ? "" : `; green ${green}`}`,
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
	const problems = [...read.problems, ...bad];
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

/** One preflight line, as `odin next` reads it: what it judged, where it is. */
export type PreflightLine = {
	readonly feature: string | null;
	readonly slice: string | null;
	readonly commit: string;
	/** The base it judged against, or null when a broken run never resolved it. */
	readonly base: string | null;
	readonly verdict: string;
	readonly summary: string;
	readonly findings: number | null;
	/** `<shard file name> line <n>`. */
	readonly where: string;
};

export type ProofRead =
	| { readonly broken: readonly string[] }
	| {
			readonly rows: readonly ReturnType<typeof publicRow>[];
			/** The newest preflight line naming (feature, slice, commit), else null. */
			readonly preflightAt: (
				feature: string | null,
				slice: string,
				commit: string,
			) => PreflightLine | null;
			/** Every preflight line naming (feature, slice), newest first. */
			readonly preflightsOf: (
				feature: string | null,
				slice: string,
			) => readonly PreflightLine[];
			/** The state of the newest run `ask` names, else null. */
			readonly stateOf: (ask: RunAsk) => string | null;
	  };

/** One re-proof as preflight plans it: a named test, or (null) a run of whole files. */
type RunAsk = {
	readonly feature: string | null;
	readonly slice: string;
	readonly commit: string;
	readonly kind: "red" | "pin";
	readonly test: string | null;
	/** The base (a full or short id) the run must be on, or null for any. */
	readonly base: string | null;
};

/** True when `line` is a run of what `ask` names. */
const isRunOf = (line: ProofRecord, ask: RunAsk): boolean =>
	line.kind === ask.kind &&
	line.feature === ask.feature &&
	line.slice === ask.slice &&
	line.commit === ask.commit &&
	(ask.base === null || (line.base ?? "").startsWith(ask.base)) &&
	(ask.test === null
		? line.tests.length === 0
		: line.tests.some((t) => t.id === ask.test));

/** The state of the run `line` for `ask`: its test's, or the whole run's verdict. */
const runStateOf = (line: ProofRecord, ask: RunAsk): string => {
	const test = line.tests.find((t) => t.id === ask.test);
	if (test !== undefined) return testState(line, test).text;
	const whole = runState(line);
	if (whole !== null) return whole.text;
	if (line.verdict === "acceptable") return PROVEN.text;
	return `not-${line.kind === "pin" ? "green" : "red"} (${line.summary})`;
};

/** Where a line stands among the others. */
type Stand = {
	readonly at: string;
	readonly file: string;
	readonly no: number;
};

type Placed = PreflightLine & Stand;

/** True when `a` is newer than `b`: line order inside a shard, else `at` then file. */
const newerPlaced = (a: Stand, b: Stand): boolean => {
	if (a.file === b.file) return a.no > b.no;
	const [at, bt] = [Date.parse(a.at), Date.parse(b.at)];
	return at !== bt ? at > bt : a.file > b.file;
};

const placedOf = (shard: Shard): Placed[] =>
	shard.lines.flatMap((line, i) => {
		if (line.kind !== "preflight") return [];
		const no = shard.numbers[i] ?? 0;
		return [
			{
				feature: line.feature,
				slice: line.slice,
				commit: line.commit,
				base: line.base ?? null,
				verdict: line.verdict,
				summary: line.summary,
				findings: line.preflight?.findings ?? null,
				where: `${basename(shard.file)} line ${no}`,
				at: line.at,
				file: shard.file,
				no,
			},
		];
	});

const plain = ({
	at: _at,
	file: _file,
	no: _no,
	...line
}: Placed): PreflightLine => line;

const newestFirst = (a: Stand, b: Stand): number => {
	if (newerPlaced(a, b)) return -1;
	return newerPlaced(b, a) ? 1 : 0;
};

/** Every problem of a read folder: its own and each shard's torn line. */
const problemsOf = (read: {
	problems: readonly string[];
	shards: readonly Shard[];
}) => [
	...read.problems,
	...read.shards.flatMap((s) => (s.bad === null ? [] : [s.bad])),
];

/** The state of the newest run in `shards` that `ask` names, or null. */
const newestRun = (shards: readonly Shard[], ask: RunAsk): string | null => {
	const [newest] = shards
		.flatMap(({ file, lines, numbers }) =>
			lines.map((line, i) => ({
				line,
				file,
				at: line.at,
				no: numbers[i] ?? 0,
			})),
		)
		.filter(({ line }) => isRunOf(line, ask))
		.sort(newestFirst);
	return newest === undefined ? null : runStateOf(newest.line, ask);
};

const NOTHING: ProofRead = {
	rows: [],
	preflightAt: () => null,
	preflightsOf: () => [],
	stateOf: () => null,
};

/** The proof record of `cwd` for `odin next` and `odin accept`: every row (unfiltered),
    its preflight lines and its runs; broken, with every problem, when any shard or the
    folder cannot be read (a torn line included). No folder yet reads as nothing. */
export const readProof = (cwd: string, io: Io = DISK): ProofRead => {
	const read = readFolder(join(commonDirOf(cwd), "odin", "proof"), io);
	if ("none" in read) return NOTHING;
	const problems = problemsOf(read);
	if (problems.length > 0) return { broken: problems };
	const { shards } = read;
	const placed = shards.flatMap(placedOf);
	const of = (feature: string | null, slice: string) =>
		placed
			.filter((p) => p.feature === feature && p.slice === slice)
			.sort(newestFirst);
	return {
		rows: rowsOf(shards, {}).map(publicRow),
		preflightAt: (feature, slice, commit) => {
			const [newest] = of(feature, slice).filter((p) => p.commit === commit);
			return newest === undefined ? null : plain(newest);
		},
		preflightsOf: (feature, slice) => of(feature, slice).map(plain),
		stateOf: (ask) => newestRun(shards, ask),
	};
};

/** `odin proof show` in `cwd`, its shards read through `io`. */
export const showProof = (
	cwd: string,
	args: readonly string[],
	io: Io = DISK,
): CommandResult => {
	const filter = parse(args);
	const folder = join(commonDirOf(cwd), "odin", "proof");
	return resultOf(readFolder(folder, io), filter);
};

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());
const LIST = schema.array(schema.string());

const DATA_SCHEMA = schema.object({
	files: LIST,
	rows: schema.array(
		schema.object({
			feature: TEXT_OR_NULL,
			slice: TEXT_OR_NULL,
			behaviour: schema.string(),
			test: TEXT_OR_NULL,
			kind: schema.oneOfValues(["red", "pin"]),
			state: schema.string(),
			green: TEXT_OR_NULL,
			commit: schema.string(),
			text: schema.string(),
		}),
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
