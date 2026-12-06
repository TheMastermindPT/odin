// tests/reviewer-durations.test.mjs — the baseline script docs/baselines/
// reviewer-durations.mjs reads a cycle log the way the cycles reader does: a finish
// uses up the start it pairs with, CRLF logs read like LF ones, a broken line is
// counted instead of crashing the run, and the window ends on the latest run's day.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"docs",
	"baselines",
	"reviewer-durations.mjs",
);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** The script's parsed JSON for a log of `lines` joined with `eol`. */
const run = (lines, eol = "\n") => {
	const dir = mkdtempSync(join(tmpdir(), "reviewer-durations-"));
	dirs.push(dir);
	const log = join(dir, "cycles.jsonl");
	writeFileSync(log, `${lines.join(eol)}${eol}`);
	const res = spawnSync(process.execPath, [SCRIPT, log], { encoding: "utf-8" });
	expect(res.stderr).toBe("");
	expect(res.status).toBe(0);
	return JSON.parse(res.stdout);
};

const line = (time, event, agent, id) =>
	JSON.stringify({ time, event, agent, agent_id: id });

describe("reviewer-durations baseline", () => {
	it("pairs each start once, counts broken lines and dates the window from the log", () => {
		const out = run(
			[
				line("2026-11-19T10:00:00.000Z", "dispatch", "old", "o1"),
				line("2026-11-19T10:05:00.000Z", "agent-done", "old", "o1"),
				line("2026-11-21T10:00:00.000Z", "dispatch", "slice-verifier", "v1"),
				line("2026-11-21T10:04:00.000Z", "agent-done", "slice-verifier", "v1"),
				// A second finish for the same start: not a second run.
				line("2026-11-21T10:30:00.000Z", "agent-done", "slice-verifier", "v1"),
				"{not json",
				"null",
				line("2026-11-26T09:00:00.000Z", "dispatch", "slice-verifier", "v2"),
				line("2026-11-26T09:10:00.000Z", "agent-done", "slice-verifier", "v2"),
			],
			"\r\n",
		);
		expect(out.window).toBe("2026-11-20..2026-11-26");
		expect(out.malformed_lines).toBe(2);
		expect(out.agents).toEqual({
			"slice-verifier": { n: 2, median_min: 7, max_min: 10 },
		});
	});

	it("says when no run falls in the window", () => {
		const out = run([
			line("2026-11-19T10:00:00.000Z", "dispatch", "old", "o1"),
		]);
		expect(out.window).toBe("2026-11-20..(no runs)");
		expect(out.agents).toEqual({});
	});
});
