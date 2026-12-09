// cycle-timing.mjs — the timing and brief-size lines of one branch's cycle
// (cycles.mjs prints them): how long each stage ran, how long the developer took
// to answer, how long each kind of agent ran, and how large the briefs each kind
// of agent was sent were. Records are the branch's parsed cycle-log lines, in log
// order. A time or size the log does not hold is said to be missing, never read
// as zero (degrade-distinguishes-broken).
//
// The lines are built from structured values the `odin stats` command also reads:
// stageSpans, waitTotals, agentRuns, briefSizes (with valuesByAgent and median).
//
// Importable: formatDuration, stageLines, waitingLine, agentLines, briefLines,
// stageSpans, waitTotals, agentRuns, briefSizes, valuesByAgent, median.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const pad = (n) => String(n).padStart(2, "0");

/** `45s`, `3m 05s` or `1h 10m` for a duration in milliseconds. */
export function formatDuration(ms) {
	const total = Math.max(0, Math.round(ms / SECOND));
	if (total < 60) return `${total}s`;
	if (total < HOUR / SECOND)
		return `${Math.floor(total / 60)}m ${pad(total % 60)}s`;
	const minutes = Math.floor(total / 60);
	return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

const timeOf = (rec) => Date.parse(rec.time);

/** Each stage start `{ stage, time, ms, skewed }`, `ms` the time until the next stage
    starts (the last stage runs until the branch's last record); `skewed` when that is
    negative: the log's clocks disagree, so `ms` is no duration (S5a-6). */
export function stageSpans(own) {
	const stages = own.filter((rec) => rec.event === "stage");
	return stages.map((rec, i) => {
		const until = timeOf(i + 1 < stages.length ? stages[i + 1] : own.at(-1));
		const ms = until - timeOf(rec);
		return { stage: rec.stage, time: rec.time, ms, skewed: ms < 0 };
	});
}

/** One `stage:` line per stage start, with the time until the next stage starts
    (the last stage runs until the branch's last record), or `clock skew`. */
export function stageLines(own) {
	return stageSpans(own).map(
		({ stage, time, ms, skewed }) =>
			`stage: ${time} ${stage} (${skewed ? "clock skew" : formatDuration(ms)})`,
	);
}

const isWait = (ms) => Number.isInteger(ms) && ms >= 0;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The developer's answer time: `{ asks, timed, ms }`, `ms` summed over the `timed`
    asks that hold a wait (an ask without one is never read as an instant answer). */
export function waitTotals(own) {
	const asks = own.filter((rec) => rec.event === "decision");
	const timed = asks.filter((rec) => isWait(rec.wait_ms));
	const ms = timed.reduce((sum, rec) => sum + rec.wait_ms, 0);
	return { asks: asks.length, timed: timed.length, ms };
}

/** The `waiting:` line: the developer's answer time over the asks that hold it. */
export function waitingLine(own) {
	const { asks, timed, ms } = waitTotals(own);
	if (asks === 0) return "waiting: none";
	const missing = asks - timed;
	const without = `${plural(missing, "ask")} without time`;
	if (timed === 0) return `waiting: not recorded (${without})`;
	const head = `waiting: ${formatDuration(ms)} over ${plural(timed, "ask")}`;
	return missing > 0 ? `${head} (${without})` : head;
}

/** Pairs each agent finish with its agent's open start, in log order. Returns the runs
    `{ agent, ms, time }` (`time` when it started), the start records never finished
    (`unfinished`: left open, with no id, or replaced by a later start of the same id
    before any finish), the finish records with no start (`orphans`) and the runs that
    finish before they start (`skewed`: the log's clocks disagree), never in `runs`. */
export function agentRuns(own) {
	const state = {
		open: new Map(),
		runs: [],
		anonymous: [],
		replaced: [],
		orphans: [],
		skewed: [],
	};
	for (const rec of own) {
		if (rec.event === "dispatch") onStart(state, rec);
		else if (rec.event === "agent-done") onFinish(state, rec);
	}
	return {
		runs: state.runs,
		unfinished: [...state.replaced, ...state.open.values(), ...state.anonymous],
		orphans: state.orphans,
		skewed: state.skewed,
	};
}

const agentIdOf = (rec) =>
	typeof rec.agent_id === "string" ? rec.agent_id : null;

/** A start opens its agent's run; an open start of the same id it replaces never
    finished. A start with no id can never be paired. */
function onStart(state, rec) {
	const id = agentIdOf(rec);
	if (id === null) {
		state.anonymous.push(rec);
		return;
	}
	const replaced = state.open.get(id);
	if (replaced !== undefined) state.replaced.push(replaced);
	state.open.set(id, rec);
}

/** A finish closes its agent's open start (a run, or a skewed one when it finishes
    before it starts), or is an orphan when it names an agent. */
function onFinish(state, rec) {
	const id = agentIdOf(rec);
	const start = id === null ? undefined : state.open.get(id);
	if (start === undefined) {
		if (typeof rec.agent === "string" && rec.agent !== "")
			state.orphans.push(rec);
		return;
	}
	state.open.delete(id);
	const run = {
		agent: agentOf(start),
		ms: timeOf(rec) - timeOf(start),
		time: start.time,
	};
	(run.ms < 0 ? state.skewed : state.runs).push(run);
}

const agentOf = (rec) => rec.agent || "(no type)";

/** Total run time per agent kind, longest first. */
function totalsByAgent(runs) {
	const totals = new Map();
	for (const { agent, ms } of runs) {
		const sum = totals.get(agent) ?? { runs: 0, ms: 0 };
		totals.set(agent, { runs: sum.runs + 1, ms: sum.ms + ms });
	}
	return [...totals].sort((a, b) => b[1].ms - a[1].ms);
}

/** `agent-time:` lines per agent kind, then any agent with no finish recorded, any run
    that finished before it started, and a diagnostic for finishes that match no start. */
export function agentLines(own) {
	const { runs, unfinished, orphans, skewed } = agentRuns(own);
	const lines = totalsByAgent(runs).map(
		([agent, sum]) =>
			`agent-time: ${agent} ${plural(sum.runs, "run")} ${formatDuration(sum.ms)}`,
	);
	if (unfinished.length > 0)
		lines.push(`agents without finish: ${unfinished.length}`);
	if (skewed.length > 0)
		lines.push(`agent runs with clock skew: ${skewed.length}`);
	const n = orphans.length;
	if (n > 0)
		lines.push(
			`diagnostic: ${n} agent finish${n === 1 ? "" : "es"} without a start`,
		);
	return lines;
}

const KB = 1024;
const MB = KB * KB;

/** `512 B`, `4.1 KB` or `1.2 MB` for a size in bytes. */
function formatBytes(bytes) {
	if (bytes < KB) return `${bytes} B`;
	if (bytes < MB) return `${(bytes / KB).toFixed(1)} KB`;
	return `${(bytes / MB).toFixed(1)} MB`;
}

/** The middle value of `sorted` (ascending); the mean of the two middle ones,
    rounded, for an even count. */
export function median(sorted) {
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? sorted[mid]
		: Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const isSize = (n) => Number.isInteger(n) && n >= 0;

/** `pick` of each item per agent kind (`(no type)` for none), each list ascending. */
export function valuesByAgent(items, pick) {
	const values = new Map();
	for (const item of items) {
		const agent = agentOf(item);
		values.set(agent, [...(values.get(agent) ?? []), pick(item)]);
	}
	for (const list of values.values()) list.sort((a, b) => a - b);
	return values;
}

/** The brief sizes per agent kind (`sizes`, each list ascending) and how many briefs
    the log holds no size for (`missing`, never read as 0 bytes). */
export function briefSizes(own) {
	const briefs = own.filter((rec) => rec.event === "brief");
	const sized = briefs.filter((rec) => isSize(rec.brief_bytes));
	return {
		sizes: valuesByAgent(sized, (rec) => rec.brief_bytes),
		missing: briefs.length - sized.length,
	};
}

/** `brief-size:` lines per agent kind (count, median and largest brief), largest
    brief first, then the briefs whose size the log does not hold. */
export function briefLines(own) {
	const { sizes, missing } = briefSizes(own);
	const lines = [...sizes]
		.sort((a, b) => b[1].at(-1) - a[1].at(-1) || a[0].localeCompare(b[0]))
		.map(
			([agent, list]) =>
				`brief-size: ${agent} ${plural(list.length, "brief")} median ${formatBytes(median(list))} max ${formatBytes(list.at(-1))}`,
		);
	if (missing > 0) lines.push(`briefs without size: ${missing}`);
	return lines;
}
