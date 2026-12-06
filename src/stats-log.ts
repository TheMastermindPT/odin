// stats-log.ts — the `odin stats` sections read from the cycle log: cycle timing per
// branch, per-agent run durations, brief sizes per agent and the mechanism-scout runs.
// Every number comes from cycle-timing.mjs (stageSpans, waitTotals, agentRuns,
// briefSizes); this file only selects the range and turns milliseconds into minutes.
//
// The range is `--since` (and `--branch`): an item belongs to it by when it started. A
// stage or an agent run that started before `--since` is out of range even when it ended
// after it, and its finish is never counted as a finish without a start, because runs
// are paired over the branch's whole log first. A section with nothing in range is
// `unavailable` with why, never a zero.

import {
	type AgentRun,
	agentRuns,
	briefSizes,
	type CycleRecord,
	median,
	stageSpans,
	valuesByAgent,
	waitTotals,
} from "../skills/_shared/cycle-timing.mjs";
import { DETACHED } from "../skills/_shared/cycles.mjs";

export type Unavailable = {
	readonly status: "unavailable";
	readonly reason: string;
};

export const unavailable = (reason: string): Unavailable => ({
	status: "unavailable",
	reason,
});

export const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

/** One diagnostic per cycle log file holding lines that are not a JSON object, naming
    the file (readAllCycleLogs' `malformedByFile`). */
export const malformedLineDiagnostics = (malformedByFile: {
	readonly [file: string]: number;
}): string[] =>
	Object.entries(malformedByFile).map(
		([file, n]) =>
			`${plural(n, "malformed cycle-log line")} skipped in ${file}`,
	);

/** A record whose `time` reads as a date: the only kind a range can place. */
export type DatedRecord = CycleRecord & { readonly time: string };

export const isDated = (rec: CycleRecord): rec is DatedRecord =>
	typeof rec.time === "string" && !Number.isNaN(Date.parse(rec.time));

export type Range = {
	/** Epoch milliseconds, or null for no lower bound. */
	readonly since: number | null;
	/** One branch (`(detached)` for a detached HEAD), or null for every branch. */
	readonly branch: string | null;
};

const SCOUT = "odin:mechanism-scout";

const inRange = (range: Range, time: string): boolean =>
	range.since === null || Date.parse(time) >= range.since;

/** Minutes to one decimal. */
const minutes = (ms: number): number => Math.round(ms / 6000) / 10;

export const branchOf = (rec: CycleRecord): string =>
	typeof rec.branch === "string" ? rec.branch : DETACHED;

/** The records per branch, in log order of each branch's first record; only the
    range's branch when it names one. */
const byBranch = (
	records: readonly DatedRecord[],
	range: Range,
): Map<string, DatedRecord[]> => {
	const groups = new Map<string, DatedRecord[]>();
	for (const rec of records) {
		const branch = branchOf(rec);
		if (range.branch !== null && branch !== range.branch) continue;
		groups.set(branch, [...(groups.get(branch) ?? []), rec]);
	}
	return groups;
};

const branchCycle = (branch: string, own: DatedRecord[], range: Range) => {
	const kept = own.filter((rec) => inRange(range, rec.time));
	const first = kept[0];
	const last = kept.at(-1);
	if (first === undefined || last === undefined) return [];
	const wait = waitTotals(kept);
	return [
		{
			branch,
			first: first.time,
			last: last.time,
			cycle_minutes: minutes(Date.parse(last.time) - Date.parse(first.time)),
			stages: stageSpans(own)
				.filter((span) => inRange(range, span.time))
				.map((span) => ({
					stage: String(span.stage),
					started: span.time,
					// A span that ends before it starts is clock skew, never a duration.
					...(span.skewed
						? { minutes: null, skewed: true }
						: { minutes: minutes(span.ms) }),
				})),
			waiting: {
				asks: wait.asks,
				timed_asks: wait.timed,
				asks_without_time: wait.asks - wait.timed,
				minutes: wait.timed > 0 ? minutes(wait.ms) : null,
			},
		},
	];
};

const cyclesSection = (groups: Map<string, DatedRecord[]>, range: Range) => {
	const branches = [...groups].flatMap(([branch, own]) =>
		branchCycle(branch, own, range),
	);
	return branches.length > 0
		? { status: "ok" as const, branches }
		: unavailable("no cycle record in range");
};

/** Every branch's agent runs, unfinished starts, orphan finishes and skewed runs (that
    finish before they start) in range, each paired over its branch's whole log. */
const rangedRuns = (groups: Map<string, DatedRecord[]>, range: Range) => {
	const timed = (rec: CycleRecord) => isDated(rec) && inRange(range, rec.time);
	const started = (run: AgentRun) => inRange(range, run.time);
	const paired = [...groups.values()].map(agentRuns);
	return {
		runs: paired.flatMap((p) => p.runs.filter(started)),
		unfinished: paired.flatMap((p) => p.unfinished.filter(timed)).length,
		orphans: paired.flatMap((p) => p.orphans.filter(timed)).length,
		skewed: paired.flatMap((p) => p.skewed.filter(started)).length,
	};
};

/** `[agent, ascending values]`, sorted by agent name. */
const sortedByAgent = <T extends CycleRecord | AgentRun>(
	items: readonly T[],
	pick: (item: T) => number,
): [string, number[]][] =>
	[...valuesByAgent(items, pick)].sort(([a], [b]) => a.localeCompare(b));

const maxOf = (sorted: readonly number[]): number => sorted.at(-1) ?? 0;

/** ` (N unfinished, M finish(es) without a start, K skewed)` when runs never paired or
    finished before they started, so a hung or crashed agent never reads as no activity;
    empty when there are none. */
const loose = ({
	unfinished,
	orphans,
	skewed,
}: ReturnType<typeof rangedRuns>): string => {
	const parts = [
		unfinished > 0 ? `${unfinished} unfinished` : "",
		orphans > 0
			? `${orphans} ${orphans === 1 ? "finish" : "finishes"} without a start`
			: "",
		skewed > 0 ? `${skewed} skewed` : "",
	].filter(Boolean);
	return parts.length > 0 ? ` (${parts.join(", ")})` : "";
};

const agentsSection = (ranged: ReturnType<typeof rangedRuns>) => {
	if (ranged.runs.length === 0)
		return unavailable(`no finished agent run in range${loose(ranged)}`);
	return {
		status: "ok" as const,
		agents: sortedByAgent(ranged.runs, (run) => run.ms).map(([agent, ms]) => ({
			agent,
			runs: ms.length,
			median_minutes: minutes(median(ms)),
			max_minutes: minutes(maxOf(ms)),
		})),
		unfinished: ranged.unfinished,
		finishes_without_start: ranged.orphans,
		skewed: ranged.skewed,
	};
};

const scoutSection = (runs: readonly AgentRun[]) => {
	const ms = runs
		.filter((run) => run.agent === SCOUT)
		.map((run) => run.ms)
		.sort((a, b) => a - b);
	if (ms.length === 0) return unavailable(`no finished ${SCOUT} run in range`);
	return {
		status: "ok" as const,
		runs: ms.length,
		total_minutes: minutes(ms.reduce((sum, n) => sum + n, 0)),
		median_minutes: minutes(median(ms)),
		max_minutes: minutes(maxOf(ms)),
	};
};

const briefsSection = (groups: Map<string, DatedRecord[]>, range: Range) => {
	const kept = [...groups.values()]
		.flat()
		.filter((rec) => inRange(range, rec.time));
	const { sizes, missing } = briefSizes(kept);
	if (sizes.size === 0)
		return unavailable(
			missing > 0
				? `${plural(missing, "brief")} without size`
				: "no brief record in range",
		);
	return {
		status: "ok" as const,
		agents: [...sizes]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([agent, bytes]) => ({
				agent,
				briefs: bytes.length,
				median_bytes: median(bytes),
				max_bytes: maxOf(bytes),
			})),
		briefs_without_size: missing,
	};
};

/** The cycle-log sections over `records` (null: there is no log). */
export const logSections = (
	records: readonly DatedRecord[] | null,
	range: Range,
) => {
	if (records === null) {
		const none = unavailable("no cycle log");
		return { cycles: none, agents: none, briefs: none, scoutRuns: none };
	}
	const groups = byBranch(records, range);
	const ranged = rangedRuns(groups, range);
	return {
		cycles: cyclesSection(groups, range),
		agents: agentsSection(ranged),
		briefs: briefsSection(groups, range),
		scoutRuns: scoutSection(ranged.runs),
	};
};
