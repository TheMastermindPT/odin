// ratchet.ts: `odin ratchet [--update [--allow-increase <id>]... [--reason <text>]] |
// --selftest`:
// numbers that may only get better, as a judging command. Each `.odin/config.json`
// `ratchets` entry is counted in the files committed at HEAD: a pattern by text search
// (ratchet-count.ts), a rule by ast-grep with its rule file read at HEAD
// (ratchet-rules.ts); the baseline is the tracked `.odin/ratchets.json` in the working
// tree. A ratchet that could not be counted at all (ast-grep missing, a rule language
// Odin cannot run) is uncertain with a `ratchet <id>: <why>` diagnostic, never passed,
// and --update refuses it like a blob that could not be counted.
//
// Check (no --update), first match wins:
//   changes-required, exit 1   a count above its baseline: the summary names the id, the
//                              baseline, the count and up to 10 `file:line` places
//   uncertain, exit 0          a ratchet with no baseline entry ("not baselined"), or a
//                              blob that could not be counted: never passed (R1)
//   acceptable, exit 0         every count at or below its baseline; one below says
//                              `can tighten: <id> <old> -> <new>; run odin ratchet
//                              --update`, and the baseline is never lowered by a check
// --update writes the current counts, the whole file at once (odin-dir.ts replaceFile),
// lowering or adding only. A count that rose refuses (changes-required, exit 1, nothing
// written) unless `--allow-increase <id>` names it with `--reason <text>`, recorded as
// `{ id: { count, raised_by_reason, raised_from } }`, `raised_from` the count it rose from
// (kept through a second raise). A later update keeps the reason while the count stays
// above `raised_from` (an older entry without one: while it holds), a new raise replaces
// it, and a count at or below it drops both, back to the bare count. A reason never
// holds a newline or other control character. A blob that could not be counted refuses
// too (uncertain, nothing written). Ids no longer configured are dropped. When git ignores
// the written file (a team `.odin/*` rule), a diagnostic says how to track it.
// In a linked worktree that uses the main checkout's ratchets (odin-config.mjs) and has no
// baseline file, the baseline is the main checkout's too, and --update is refused
// (changes-required, nothing written) with the folder to run it in.
// --selftest, alone, runs each rule ratchet's planted-violation test over the working
// tree's rule and test files and nothing else (ratchet-selftest.ts); the plain check
// never runs one.
// Broken (exit 2): a bad call, outside git, a config or baseline that cannot be used.
// No output ever holds a counted line's text or a pattern: places are `file:line` only.

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	findOdinConfig,
	loadOdinConfig,
	type RatchetEntry,
	type RuleRatchetEntry,
} from "../skills/_shared/odin-config.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	type Context,
	schema,
	UsageError,
} from "./contract.ts";
import { gitProblem, gitTop, runGit } from "./git.ts";
import { fileAt } from "./git-rev.ts";
import { odinDirOf, replaceFile } from "./odin-dir.ts";
import {
	BASELINE_PATH,
	type Baseline,
	type BaselineEntry,
	hasControlCharacter,
	judge,
	parseBaseline,
	RATCHET_STATES,
	type RatchetRow,
} from "./ratchet-count.ts";
import { countAllRatchets } from "./ratchet-rules.ts";
import { SELFTEST_RESULTS, selftestRules } from "./ratchet-selftest.ts";
import { headIsBorn } from "./scan-git.ts";

const USAGE =
	"odin ratchet [--update [--allow-increase <id>]... [--reason <text>]] | --selftest";

type Options = {
	readonly selftest: boolean;
	readonly update: boolean;
	readonly allow: readonly string[];
	readonly reason?: string;
};

const parse = (args: readonly string[]): Options => {
	const { values, positionals } = parseCall(args, {
		selftest: { type: "boolean" },
		update: { type: "boolean" },
		"allow-increase": { type: "string", multiple: true },
		reason: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	const selftest = values.selftest === true;
	if (selftest && args.length > 1)
		throw new UsageError("--selftest goes alone");
	const given = {
		update: values.update === true,
		allow: values["allow-increase"] ?? [],
		reason: values.reason?.trim(),
	};
	const problem = pairingProblem(given) ?? reasonProblem(given.reason);
	if (problem !== null) throw new UsageError(problem);
	const { reason, ...rest } = given;
	return { selftest, ...rest, ...(reason ? { reason } : {}) };
};

/** Why the given flags do not go together, or null when they do. */
const pairingProblem = (given: {
	readonly update: boolean;
	readonly allow: readonly string[];
	readonly reason: string | undefined;
}): string | null => {
	const allowing = given.allow.length > 0;
	const reasoned = given.reason !== undefined;
	const raising = allowing || reasoned;
	if (raising && !given.update)
		return "--allow-increase and --reason go with --update";
	if (allowing && !given.reason) return "--allow-increase needs --reason <why>";
	if (reasoned && !allowing) return "--reason goes with --allow-increase <id>";
	return null;
};

/** Why `reason` cannot be recorded, or null when it can: it is shown on one line. */
const reasonProblem = (reason: string | undefined): string | null =>
	reason !== undefined && hasControlCharacter(reason)
		? "--reason must not hold a newline or other control character"
		: null;

/** The baseline file's text under `root`; undefined when the file is missing. */
const baselineTextIn = (root: string): string | undefined => {
	try {
		return readFileSync(join(root, BASELINE_PATH), "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Error(
			`${BASELINE_PATH}: cannot be read (${(error as NodeJS.ErrnoException).code ?? error})`,
		);
	}
};

/** The baseline the ratchets of `root` are judged against (none: empty), and the main
    checkout it is kept in, null for `root` itself: with the ratchets of the main
    checkout's config and no baseline file here, that checkout's baseline goes with them. */
const readBaseline = (
	root: string,
): { readonly prev: Baseline; readonly keptIn: string | null } => {
	const own = baselineTextIn(root);
	const keptIn = own === undefined ? findOdinConfig(root).main : null;
	const text = keptIn === null ? own : baselineTextIn(keptIn);
	return { prev: text === undefined ? new Map() : parseBaseline(text), keptIn };
};

/** The refusal of `--update` in a worktree whose ratchets and baseline are those of the
    main checkout `main`: a baseline written here would accept any rise. */
const updateThere = (
	main: string,
	rows: readonly RatchetRow[],
	notes: readonly string[],
): CommandResult =>
	result(
		"changes-required",
		`ratchet: not updated: the ratchets and their baseline are those of the main checkout; run odin ratchet --update in ${main}.`,
		{ updated: false, ratchets: rows },
		notes,
	);

/** The baseline committed at `rev`; none when it is not tracked there. */
export const baselineAt = (root: string, rev: string): Baseline => {
	const text = fileAt({ root, rev, path: BASELINE_PATH });
	return text === undefined ? new Map() : parseBaseline(text);
};

/** Where ratchets are counted: the repository, the revision (null: an unborn HEAD),
    and the clock the rule run is timed by (performance.now when left out). */
export type CountAt = {
	readonly root: string;
	readonly rev: string | null;
	readonly now?: () => number;
};

/** Each configured ratchet judged at `rev` against `baseline`, with the count's
    notes; a rule file is read at `ruleRev(entry)`, `rev` when not given. */
export const ratchetRows = (
	{ root, rev, now }: CountAt,
	ratchets: readonly RatchetEntry[],
	baseline: Baseline,
	ruleRev?: (entry: RuleRatchetEntry) => string | null,
): { readonly rows: RatchetRow[]; readonly notes: string[] } => {
	const { counts, notes } = countAllRatchets(
		{ top: root },
		rev,
		ratchets,
		ruleRev,
		...(now === undefined ? [] : [{ now }]),
	);
	return { rows: counts.map((count) => judge(count, baseline)), notes };
};

const ofState = (rows: readonly RatchetRow[], state: RatchetRow["state"]) =>
	rows.filter((row) => row.state === state);

/** `<id> <baseline> -> <count>`, with its places when asked. */
export const rose = (row: RatchetRow, places = false): string =>
	`${row.id} ${row.baseline} -> ${row.count}${places && row.where.length > 0 ? ` at ${row.where.join(", ")}` : ""}`;

const tightenNotes = (rows: readonly RatchetRow[]): string[] =>
	ofState(rows, "can tighten").map(
		(row) =>
			`can tighten: ${row.id} ${row.baseline} -> ${row.count}; run odin ratchet --update`,
	);

const unsureNotes = (rows: readonly RatchetRow[]): string[] =>
	rows.flatMap((row) => [
		...(row.uncounted === null ? [] : [`ratchet ${row.id}: ${row.uncounted}`]),
		...row.unsure.map(
			(path) =>
				`ratchet ${row.id}: ${path} could not be counted (too large, unreadable, binary or a link)`,
		),
	]);

/** A row counted whole: a count, and nothing left unsure. */
type WholeRow = Extract<RatchetRow, { readonly uncounted: null }>;

/** True when a row's count is a whole answer. */
const isWhole = (row: RatchetRow): row is WholeRow =>
	row.uncounted === null && row.unsure.length === 0;

/** True when a row's count is not a whole answer. */
const notWhole = (row: RatchetRow): boolean => !isWhole(row);

const STATE = schema.oneOfValues(RATCHET_STATES);
const STRINGS = schema.array(schema.string());

const CHECK_DATA = schema.object({
	updated: schema.boolean(),
	ratchets: schema.array(
		schema.object({
			id: schema.string(),
			baseline: schema.oneOf(schema.integer(), schema.null()),
			count: schema.oneOf(schema.integer(), schema.null()),
			state: STATE,
			where: STRINGS,
			unsure: STRINGS,
			uncounted: schema.oneOf(schema.string(), schema.null()),
		}),
	),
});

const SELFTEST_DATA = schema.object({
	selftests: schema.array(
		schema.object({
			id: schema.string(),
			result: schema.oneOfValues(SELFTEST_RESULTS),
		}),
	),
});

const DATA_SCHEMA = schema.oneOf(CHECK_DATA, SELFTEST_DATA);

type Verdict = "acceptable" | "uncertain" | "changes-required";

const result = (
	verdict: Verdict,
	summary: string,
	data: object,
	diagnostics: readonly string[],
): CommandResult => ({
	status: "ok",
	exitCode: verdict === "changes-required" ? 1 : 0,
	verdict,
	summary,
	data,
	diagnostics,
});

const check = (
	rows: readonly RatchetRow[],
	countNotes: readonly string[],
): CommandResult => {
	const data = { updated: false, ratchets: rows };
	const notes = [...tightenNotes(rows), ...unsureNotes(rows), ...countNotes];
	const failed = ofState(rows, "failed");
	if (failed.length > 0)
		return result(
			"changes-required",
			`ratchet: ${failed.length} above its baseline: ${failed.map((row) => rose(row, true)).join("; ")}`,
			data,
			notes,
		);
	const missing = ofState(rows, "not baselined").map((row) => row.id);
	const unsure = ofState(rows, "uncertain").map((row) => row.id);
	if (missing.length > 0 || unsure.length > 0)
		return result(
			"uncertain",
			[
				"ratchet:",
				...(missing.length > 0
					? [`not baselined: ${missing.join(", ")}; run odin ratchet --update.`]
					: []),
				...(unsure.length > 0
					? [`not fully counted: ${unsure.join(", ")}.`]
					: []),
			].join(" "),
			data,
			notes,
		);
	const summary =
		rows.length === 0
			? "ratchet: no ratchets configured."
			: `ratchet: ${rows.length} at or below their baseline.`;
	return result("acceptable", summary, data, notes);
};

type Written = number | BaselineEntry;

/** A raised entry: its count and reason, and the count it rose from when known. */
const raisedEntry = ({
	count,
	reason,
	from,
}: {
	readonly count: number;
	readonly reason: string;
	readonly from: number | undefined;
}): BaselineEntry =>
	from === undefined
		? { count, raised_by_reason: reason }
		: { count, raised_by_reason: reason, raised_from: from };

/** The raise `kept` records, kept for `row`'s count: while it stays above the count
    the raise started from (an older entry without one: at or above its own count);
    else the bare count. */
const keptRaise = (row: WholeRow, kept: BaselineEntry | undefined): Written => {
	const { count } = row;
	const reason = kept?.raised_by_reason;
	if (kept === undefined || reason === undefined) return count;
	const from = kept.raised_from;
	const holds = from === undefined ? count >= kept.count : count > from;
	return holds ? raisedEntry({ count, reason, from }) : count;
};

/** What one row is written as: raised now, with the given reason and the count it
    rose from; a raise kept (keptRaise); else the bare count. */
const entryOf = (
	row: WholeRow,
	raise: { readonly ids: ReadonlySet<string>; readonly reason?: string },
	prev: Baseline,
): Written => {
	const kept = prev.get(row.id);
	if (raise.ids.has(row.id) && raise.reason !== undefined)
		return raisedEntry({
			count: row.count,
			reason: raise.reason,
			from: kept?.raised_from ?? kept?.count,
		});
	return keptRaise(row, kept);
};

/** The baseline file's text for `rows`, the raised ones with their reason. */
const baselineText = (
	rows: readonly WholeRow[],
	raise: { readonly ids: ReadonlySet<string>; readonly reason?: string },
	prev: Baseline,
): string => {
	const entries = rows.map((row) => [row.id, entryOf(row, raise, prev)]);
	return `${JSON.stringify(Object.fromEntries(entries), null, "\t")}\n`;
};

/** What --update writes from: the judged rows, the baseline before, and the count's
    notes (each outcome names them). */
type Judged = {
	readonly rows: readonly RatchetRow[];
	readonly prev: Baseline;
	readonly notes: readonly string[];
};

const update = (
	root: string,
	{ rows, prev, notes }: Judged,
	options: Options,
): CommandResult => {
	const unknown = options.allow.filter((id) => !rows.some((r) => r.id === id));
	if (unknown.length > 0)
		throw new UsageError(
			`--allow-increase names no configured ratchet: ${unknown.join(", ")}`,
		);
	const data = { updated: false, ratchets: rows };
	const unsure = rows.filter(notWhole);
	if (unsure.length > 0)
		return result(
			"uncertain",
			`ratchet: not updated: ${unsure.map((row) => row.id).join(", ")} could not be fully counted.`,
			data,
			[...unsureNotes(rows), ...notes],
		);
	const up = ofState(rows, "failed");
	const refused = up.filter((row) => !options.allow.includes(row.id));
	if (refused.length > 0)
		return result(
			"changes-required",
			`ratchet: not updated: ${refused.map((row) => rose(row)).join("; ")} rose; pass ${refused.map((row) => `--allow-increase ${row.id}`).join(" ")} --reason <why> to raise it.`,
			data,
			[...notes],
		);
	mkdirSync(join(root, ".odin"), { recursive: true });
	const dir = odinDirOf(root, "odin ratchet", BASELINE_PATH);
	const raised = new Set(up.map((row) => row.id));
	const raise = {
		ids: raised,
		...(options.reason === undefined ? {} : { reason: options.reason }),
	};
	replaceFile(
		join(dir, "ratchets.json"),
		baselineText(rows.filter(isWhole), raise, prev),
	);
	return result(
		"acceptable",
		`ratchet: ${BASELINE_PATH} written for ${rows.length} ratchet(s)${raised.size > 0 ? `, raised: ${[...raised].join(", ")}` : ""}.`,
		{ updated: true, ratchets: rows },
		[...ignoredNote(root), ...notes],
	);
};

/** A note when git ignores the baseline, which must be tracked to be shared. */
const ignoredNote = (root: string): string[] => {
	const run = runGit(root, ["check-ignore", "-q", "--", BASELINE_PATH]);
	if (run.status === 1) return [];
	if (run.ok)
		return [
			`git ignores ${BASELINE_PATH}, which must be tracked: add !${BASELINE_PATH} to .gitignore, or commit it with git add -f`,
		];
	return [
		`cannot tell whether git ignores ${BASELINE_PATH}: ${gitProblem(run)}`,
	];
};

/** --selftest: the rule ratchets' planted-violation tests, nothing counted. */
const selftest = (
	root: string,
	ratchets: readonly RatchetEntry[],
): CommandResult => {
	const { verdict, summary, rows, notes } = selftestRules(root, ratchets);
	return result(verdict, summary, { selftests: rows }, notes);
};

const run = (args: readonly string[], { cwd, now }: Context): CommandResult => {
	const options = parse(args);
	const root = gitTop(cwd);
	const { ratchets } = loadOdinConfig(root);
	if (options.selftest) return selftest(root, ratchets);
	const rev = headIsBorn({ top: root }) ? "HEAD" : null;
	const { prev, keptIn } = readBaseline(root);
	const { rows, notes } = ratchetRows(
		{ root, rev, ...(now === undefined ? {} : { now }) },
		ratchets,
		prev,
	);
	if (!options.update) return check(rows, notes);
	return keptIn === null
		? update(root, { rows, prev, notes }, options)
		: updateThere(keptIn, rows, notes);
};

export const ratchetCommand: Command = {
	name: "ratchet",
	summary:
		"Check the configured ratchets (counts in committed files that may only go down) against .odin/ratchets.json, or --update it, lowering only; --selftest runs the rule ratchets' own tests.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run,
};
