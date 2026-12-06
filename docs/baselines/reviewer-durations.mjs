// reviewer-durations.mjs — how long each subagent ran, from a cycle log
// (`<git-common-dir>/<plugin>/cycles.jsonl`): a dispatch line and the agent-done line
// with the same agent_id make one run. Prints per agent, for runs dispatched on or after
// 2026-11-20: count, median and max minutes. The window ends on the day of the latest
// run counted. Lines that are not a JSON object are skipped and counted
// (`malformed_lines`), never fatal. It produced reviewer-durations-2026-11.json and takes
// the same numbers for Odin's own log.
//
//   node docs/baselines/reviewer-durations.mjs <cycles.jsonl>

import { readFileSync } from "node:fs";

const SINCE = "2026-11-20";

/** Each line parsed; a line that is not a JSON object is counted, not kept. */
const parseRows = (text) => {
	const rows = [];
	let malformed = 0;
	for (const line of text.split(/\r?\n/).filter((l) => l.trim() !== "")) {
		const row = parseRow(line);
		if (row) rows.push(row);
		else malformed++;
	}
	return { rows, malformed };
};

const parseRow = (line) => {
	try {
		const row = JSON.parse(line);
		return row && typeof row === "object" && !Array.isArray(row) ? row : null;
	} catch {
		return null;
	}
};

// In log order: a finish pairs with the latest dispatch of its agent_id *before* it
// (SubagentStart also fires on resume, after an earlier finish). A paired start is
// used up, so a second finish for it is not counted again.
const pairRuns = (rows) => {
	const starts = new Map();
	const runs = [];
	for (const r of rows) {
		if (r.event === "dispatch" && r.agent_id) starts.set(r.agent_id, r);
		const start = r.event === "agent-done" ? starts.get(r.agent_id) : undefined;
		if (!start) continue;
		starts.delete(r.agent_id);
		if (start.time >= SINCE) runs.push({ start, done: r });
	}
	return runs;
};

const minutesOf = ({ start, done }) =>
	(Date.parse(done.time) - Date.parse(start.time)) / 60000;

const median = (values) => {
	const sorted = [...values].sort((x, y) => x - y);
	const mid = sorted.length >> 1;
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const byAgent = (runs) => {
	const minutes = {};
	for (const run of runs)
		(minutes[run.start.agent] ??= []).push(minutesOf(run));
	return Object.fromEntries(
		Object.entries(minutes).map(([agent, list]) => [
			agent,
			{
				n: list.length,
				median_min: +median(list).toFixed(1),
				max_min: +Math.max(...list).toFixed(1),
			},
		]),
	);
};

/** `SINCE..<day of the latest run dispatched>`, or `SINCE..(no runs)`. */
const windowOf = (runs) => {
	const last = runs
		.map(({ start }) => start.time.slice(0, 10))
		.sort()
		.at(-1);
	return `${SINCE}..${last ?? "(no runs)"}`;
};

const source = process.argv[2];
const { rows, malformed } = parseRows(readFileSync(source, "utf8"));
const runs = pairRuns(rows);

console.log(
	JSON.stringify(
		{
			source,
			window: windowOf(runs),
			pairing: "dispatch->agent-done by agent_id",
			malformed_lines: malformed,
			agents: byAgent(runs),
		},
		null,
		2,
	),
);
