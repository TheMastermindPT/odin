// stats.ts — `odin stats`: a zero-LLM report over the logs Odin already keeps, as an
// action command (no verdict). It reads the cycle log: the per-worktree shards under
// `<git-common-dir>/odin/cycles/` and the legacy `cycles.jsonl` together (cycles.mjs
// readAllCycleLogs; `data.log_files` names each file read; cycle-timing.mjs computes
// every time and size) and
// the triaged review tables under the repository's `.odin/` (review-yield.mjs reads them).
//
// `data` holds one section per question, each ok with its numbers or
// `{ status: "unavailable", reason }`, never a 0 standing in for a gap:
//   cycles            per branch: first and last record, cycle and stage minutes, waiting
//   agents            per agent: runs, median and max minutes (dispatch → agent-done)
//   briefs            per agent: briefs, median and max bytes; briefs without size
//   review_yield      per reviewer source: findings by resolution bucket and yield
//   mechanism_scout   runs (the odin:mechanism-scout agent runs) and triage (fixed —
//                     mechanism: versus fixed — patch:)
//
// `--since <YYYY-MM-DD | ISO time with Z or offset>` keeps what started on or after it;
// `--branch <name>` (`(detached)` for a detached HEAD) keeps one branch. No log is ok
// with every log section `unavailable: no cycle log`. A line that is not a JSON object
// is counted in `malformed_lines` (its diagnostic names its file) and a record without a
// readable time in
// `undated_records`, each with a diagnostic, never fatal. A bad argument, a cwd in no
// repository or a log that cannot be read is a broken call (exit 2).

import { join } from "node:path";
import {
	cycleCommonAt,
	cycleLogPath,
	readAllCycleLogs,
} from "../skills/_shared/cycles.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { gitProblem, runGit } from "./git.ts";
import {
	type DatedRecord,
	isDated,
	logSections,
	malformedLineDiagnostics,
	plural,
	type Range,
} from "./stats-log.ts";
import { reviewSections } from "./stats-reviews.ts";
import { STATS_DATA_SCHEMA } from "./stats-schema.ts";

const USAGE = "odin stats [--since <date>] [--branch <name>]";

// A date, or a time that says its zone: a bare local time would shift with the machine.
const SINCE =
	/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** Whether the typed year, month and day of a `--since` value (SINCE's three groups)
    name a real day, checked in UTC before any zone offset applies: Date.parse rolls
    2026-02-31 into March instead of rejecting it (S5a-4). */
const isRealDay = ([, year, month, date]: RegExpExecArray): boolean => {
	const [y, m, d] = [Number(year), Number(month) - 1, Number(date)];
	const day = new Date(Date.UTC(y, m, d));
	return (
		day.getUTCFullYear() === y &&
		day.getUTCMonth() === m &&
		day.getUTCDate() === d
	);
};

/** Epoch milliseconds of a `--since` value; a UsageError for anything else. */
const parseSince = (value: string): number => {
	const typed = SINCE.exec(value);
	const ms = typed && isRealDay(typed) ? Date.parse(value) : Number.NaN;
	if (Number.isNaN(ms))
		throw new UsageError(
			`--since needs a date (YYYY-MM-DD) or an ISO time with Z or an offset: ${value}`,
		);
	return ms;
};

const parseRange = (args: readonly string[]): Range => {
	const { values, positionals } = parseCall(args, {
		since: { type: "string" },
		branch: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	if (values.branch === "")
		throw new UsageError("--branch needs a branch name");
	return {
		since: values.since === undefined ? null : parseSince(values.since),
		branch: values.branch ?? null,
	};
};

/** The repository's review folder: `.odin` at its real top folder. */
const reviewRootAt = (cwd: string): string => {
	const top = runGit(cwd, ["rev-parse", "--show-toplevel"]);
	if (!top.ok)
		throw new Error(
			`cannot find the repository's top folder: ${gitProblem(top)}`,
		);
	return join(realPath(top.stdout.trim()), ".odin");
};

type LogRead = {
	/** The dated records, or null when there is no log. */
	readonly records: DatedRecord[] | null;
	readonly malformed: number;
	readonly malformedByFile: { readonly [file: string]: number };
	readonly undated: number;
	readonly files: readonly string[];
};

const readCycleLog = (commonDir: string): LogRead => {
	const read = readAllCycleLogs(commonDir);
	const dated = read.records.filter(isDated);
	return {
		records: read.exists ? dated : null,
		malformed: read.malformed,
		malformedByFile: read.malformedByFile,
		undated: read.records.length - dated.length,
		files: read.files,
	};
};

const logDiagnostics = ({ malformedByFile, undated }: LogRead): string[] => [
	...malformedLineDiagnostics(malformedByFile),
	...(undated > 0
		? [`${plural(undated, "cycle record")} without a readable time skipped`]
		: []),
];

const statusOf = (section: object): unknown =>
	"status" in section ? section.status : undefined;

/** `stats: 4 of 6 sections available (unavailable: briefs, review_yield)`. */
const summaryOf = (sections: { readonly [name: string]: object }): string => {
	const names = Object.keys(sections);
	const gaps = names.filter((name) => statusOf(sections[name] ?? {}) !== "ok");
	const head = `stats: ${names.length - gaps.length} of ${names.length} sections available`;
	return gaps.length > 0 ? `${head} (unavailable: ${gaps.join(", ")})` : head;
};

export const statsCommand: Command = {
	name: "stats",
	summary:
		"Report cycle and stage times, agent run times, brief sizes, review yield and mechanism-scout triage from the logs; read-only.",
	usage: USAGE,
	judges: false,
	dataSchema: STATS_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const range = parseRange(args);
		const common = cycleCommonAt(cwd);
		const reviewRoot = reviewRootAt(cwd);
		const read = readCycleLog(common);
		const fromLog = logSections(read.records, range);
		const reviews = reviewSections(reviewRoot, {
			since: range.since !== null,
			branch: range.branch !== null,
		});
		const sections = {
			cycles: fromLog.cycles,
			agents: fromLog.agents,
			briefs: fromLog.briefs,
			review_yield: reviews.reviewYield,
			"mechanism_scout.runs": fromLog.scoutRuns,
			"mechanism_scout.triage": reviews.triage,
		};
		return {
			status: "ok",
			exitCode: 0,
			summary: summaryOf(sections),
			data: {
				log: cycleLogPath(common),
				log_files: [...read.files],
				review_root: reviewRoot,
				scope: {
					since:
						range.since === null ? null : new Date(range.since).toISOString(),
					branch: range.branch,
				},
				malformed_lines: read.malformed,
				undated_records: read.undated,
				cycles: fromLog.cycles,
				agents: fromLog.agents,
				briefs: fromLog.briefs,
				review_yield: reviews.reviewYield,
				mechanism_scout: { runs: fromLog.scoutRuns, triage: reviews.triage },
			},
			diagnostics: [...logDiagnostics(read), ...reviews.diagnostics],
		};
	},
};
