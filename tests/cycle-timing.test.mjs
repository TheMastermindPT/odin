// tests/cycle-timing.test.mjs — cycle-timing.mjs's text lines over clock skew and
// replaced starts (W3a S5a-6): a run or a stage that ends before it starts is said to be
// skewed, never shown as a 0s duration, and a start replaced by a later start of the
// same agent_id before any finish is counted as without a finish.

import { describe, expect, it } from "vitest";
import {
	agentLines,
	agentRuns,
	stageLines,
} from "../skills/_shared/cycle-timing.mjs";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const at = (minute) => new Date(T0 + minute * 60_000).toISOString();
const start = (minute, id) => ({
	event: "dispatch",
	agent: "x",
	agent_id: id,
	time: at(minute),
});
const done = (minute, id) => ({
	event: "agent-done",
	agent: "x",
	agent_id: id,
	time: at(minute),
});

describe("cycle-timing over skew and replaced starts (S5a-6)", () => {
	it("a run that finishes before it starts is skewed, out of the totals", () => {
		const own = [
			start(10, "a1"),
			done(5, "a1"),
			start(20, "a2"),
			done(22, "a2"),
		];
		expect(agentRuns(own).skewed).toEqual([
			{ agent: "x", ms: -5 * 60_000, time: at(10) },
		]);
		expect(agentLines(own)).toEqual([
			"agent-time: x 1 run 2m 00s",
			"agent runs with clock skew: 1",
		]);
	});

	it("resume after a finish is two runs; a start replaced before any finish is unfinished", () => {
		const resumed = [
			start(0, "a1"),
			done(5, "a1"),
			start(10, "a1"),
			done(12, "a1"),
		];
		expect(agentRuns(resumed)).toMatchObject({ unfinished: [], skewed: [] });
		expect(agentRuns(resumed).runs).toHaveLength(2);
		const replaced = [start(0, "a1"), start(3, "a1"), done(10, "a1")];
		const paired = agentRuns(replaced);
		expect(paired.runs).toEqual([{ agent: "x", ms: 7 * 60_000, time: at(3) }]);
		expect(paired.unfinished).toEqual([replaced[0]]);
		expect(agentLines(replaced)).toEqual([
			"agent-time: x 1 run 7m 00s",
			"agents without finish: 1",
		]);
	});

	it("a stage that ends before it starts reads clock skew, never 0s", () => {
		const own = [
			{ event: "stage", stage: "design", time: at(10) },
			{ event: "stage", stage: "implement", time: at(4) },
		];
		expect(stageLines(own)).toEqual([
			`stage: ${at(10)} design (clock skew)`,
			`stage: ${at(4)} implement (0s)`,
		]);
	});
});

describe("cycle-timing orphan filtering (#9)", () => {
	it("ignores unmatched agent-done rows with null, empty, or omitted agent while keeping named orphans and paired runs", () => {
		const anonymousOrphans = [
			{ event: "agent-done", agent: null, agent_id: "e1", time: at(1) },
			{ event: "agent-done", agent: "", agent_id: "e2", time: at(2) },
			{ event: "agent-done", agent_id: "e3", time: at(3) },
		];
		expect(agentRuns(anonymousOrphans).orphans).toEqual([]);

		// Paired dispatch + agent-done still closes normally even when finish has agent: null.
		const pairedWithNullFinish = [
			start(0, "p1"),
			{ event: "agent-done", agent: null, agent_id: "p1", time: at(4) },
		];
		const paired = agentRuns(pairedWithNullFinish);
		expect(paired.runs).toEqual([{ agent: "x", ms: 4 * 60_000, time: at(0) }]);
		expect(paired.orphans).toEqual([]);

		// Unmatched agent-done with a real agent name still counts as an orphan.
		const namedOrphan = {
			event: "agent-done",
			agent: "odin:slice-verifier",
			agent_id: "n1",
			time: at(5),
		};
		expect(agentRuns([namedOrphan]).orphans).toEqual([namedOrphan]);
	});
});
