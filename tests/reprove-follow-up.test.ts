// reprove-follow-up.test.ts: the follow-up runs of `odin reprove-red` (odin#69), with a
// stand-in for the helper: at most FOLLOW_UP_CAP files run, the rest keep their
// `data.rerun` calls and are named, and each run's own diagnostics are carried through
// under its file.

import { describe, expect, it } from "vitest";
import type { ReproveResult } from "../skills/_shared/reprove-red.mjs";
import {
	brokenFollowUp,
	FOLLOW_UP_CAP,
	followUpLines,
	followUpsOf,
} from "../src/reprove-follow-up.ts";
import { judge } from "../src/reprove-red.ts";

const CALL = {
	links: [],
	supports: [],
	env: [],
	timeout: 600,
	command: ["python", "-m", "pytest", "--junitxml={report}", "{tests}"],
};

/** A result whose named tests are `tests` (`[id, bucket]`), with `diagnostics`. */
const resultOf = (
	outcome: string,
	tests: readonly (readonly [string, string])[],
	diagnostics: readonly string[] = [],
) =>
	({
		args: [],
		call: CALL,
		commit: "c".repeat(40),
		base: "b".repeat(40),
		header: [],
		supportOverlaid: [],
		tests: tests.map(([id, bucket]) => ({ id, bucket })),
		loadErrors: [],
		diagnostics,
		childRecordsIncomplete: false,
		unchangedRed: [],
		outcome,
		runner: [],
		exit: 1,
		log: "log",
	}) as unknown as ReproveResult;

const fileId = (n: number) => `tests/test_${n}.py::test_b${n}`;

describe("follow-up runs (odin#69)", () => {
	it("runs at most the cap of files, and names the rest, which keep their rerun calls", () => {
		const files = FOLLOW_UP_CAP + 2;
		const first = resultOf("red (import)", [
			["tests/test_new.py::test_a", "failed-import"],
			...Array.from(
				{ length: files },
				(_, i) => [fileId(i), "unavailable"] as const,
			),
		]);
		const runs: (readonly string[])[] = [];
		const plan = followUpsOf(first, (args) => {
			runs.push(args);
			const id = args[args.indexOf("--test") + 1] ?? "";
			return resultOf("red", [[id, "failed"]]);
		});
		expect(runs).toHaveLength(FOLLOW_UP_CAP);
		expect(plan.skipped).toEqual([
			`tests/test_${FOLLOW_UP_CAP}.py`,
			`tests/test_${FOLLOW_UP_CAP + 1}.py`,
		]);
		expect(followUpLines(plan).at(-1)).toBe(
			`follow-up runs capped at ${FOLLOW_UP_CAP} files; these keep their data.rerun calls: tests/test_${FOLLOW_UP_CAP}.py, tests/test_${FOLLOW_UP_CAP + 1}.py`,
		);
	});

	it("carries each follow-up run's own diagnostics, under its file", () => {
		const first = resultOf("red (import)", [
			["tests/test_new.py::test_a", "failed-import"],
			[fileId(1), "unavailable"],
		]);
		const plan = followUpsOf(first, () =>
			resultOf(
				"red",
				[[fileId(1), "failed"]],
				["diagnostic: not overlaid: tests/helpers.py"],
			),
		);
		expect(followUpLines(plan)).toEqual([
			"the runner stopped before tests/test_1.py; re-proved it in its own run: red",
			"tests/test_1.py: not overlaid: tests/helpers.py",
		]);
	});

	it("a follow-up the command alone would call broken is broken: a red run with no report", () => {
		const missing = {
			...resultOf("red", [["tests/b.spec.ts::b2", "unavailable"]]),
			report: "missing",
		} as ReproveResult;
		expect(
			brokenFollowUp([{ file: "tests/b.spec.ts", result: missing }], judge),
		).toBe(
			"follow-up run of tests/b.spec.ts broken: report missing: named tests unavailable in a red run",
		);
	});
});
