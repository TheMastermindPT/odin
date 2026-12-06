// tests/rerun-failed.test.mjs — `pnpm test:rerun-failed` (scripts/dev/rerun-failed.mjs)
// re-runs the files the last full run failed, and never reads a missing or broken report
// as "nothing failed"; `pnpm test:local` (scripts/dev/test-local.mjs) is that run with a
// stretched timeout scale.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	failedFilesOf,
	LAST_RUN_REPORT,
	readLastRun,
} from "../scripts/dev/rerun-failed.mjs";
import { localEnv } from "../scripts/dev/test-local.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = mkdtempSync(join(tmpdir(), "odin-rerun-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const result = (name, status) => ({ name, status });
const report = (testResults, success = true) => ({ success, testResults });

describe("failedFilesOf", () => {
	it("names the failed files relative to the root, with /", () => {
		const root = join(TMP, "repo");
		const files = failedFilesOf(
			report(
				[
					result(join(root, "tests", "a.test.mjs"), "failed"),
					result(join(root, "tests", "b.test.mjs"), "passed"),
					result(join(root, "tests", "c.test.ts"), "failed"),
				],
				false,
			),
			root,
		);
		expect(files).toEqual({ files: ["tests/a.test.mjs", "tests/c.test.ts"] });
	});

	it("reads a run with no failed file as nothing to re-run", () => {
		expect(
			failedFilesOf(report([result("/r/tests/a.test.mjs", "passed")]), "/r"),
		).toEqual({ files: [] });
	});

	it("calls a failed run with no failed file broken", () => {
		const verdict = failedFilesOf(
			report([result("/r/tests/a.test.mjs", "passed")], false),
			"/r",
		);
		expect(verdict.broken).toMatch(
			/^the last run failed outside any test file/,
		);
	});

	it("calls a report without testResults broken", () => {
		for (const bad of [{}, null, { testResults: "x" }]) {
			expect(failedFilesOf(bad, "/r").broken).toBe(
				"the report has no testResults (not a Vitest JSON report)",
			);
		}
	});
});

describe("readLastRun", () => {
	it("says there is no report, never that nothing failed", () => {
		const verdict = readLastRun(join(TMP, "absent.json"), TMP);
		expect(verdict).toEqual({
			broken: `no report from a previous full run at ${LAST_RUN_REPORT}: run \`pnpm test\` first`,
		});
	});

	it("calls a report that is not JSON broken", () => {
		const path = join(TMP, "cut.json");
		writeFileSync(path, '{"testResults": [');
		expect(readLastRun(path, TMP).broken).toMatch(/is not valid JSON/);
	});

	it("reads the failed files of a written report", () => {
		const path = join(TMP, "last.json");
		writeFileSync(
			path,
			JSON.stringify(
				report([result(join(TMP, "tests", "x.test.mjs"), "failed")], false),
			),
		);
		expect(readLastRun(path, TMP)).toEqual({ files: ["tests/x.test.mjs"] });
	});
});

describe("the scripts that write the report", () => {
	const scripts = JSON.parse(
		readFileSync(join(ROOT, "package.json"), "utf-8"),
	).scripts;

	it("pnpm test writes the JSON report where test:rerun-failed reads it", () => {
		expect(scripts.test).toContain("--reporter=default");
		expect(scripts.test).toContain(
			`--reporter=json --outputFile.json=${LAST_RUN_REPORT}`,
		);
		expect(scripts["test:rerun-failed"]).toBe(
			"node scripts/dev/rerun-failed.mjs",
		);
		expect(scripts["test:local"]).toBe("node scripts/dev/test-local.mjs");
	});

	it("test:local defaults the scale to 3 and keeps one already set", () => {
		expect(localEnv({ A: "1" })).toEqual({
			A: "1",
			ODIN_TEST_TIMEOUT_SCALE: "3",
		});
		expect(localEnv({ ODIN_TEST_TIMEOUT_SCALE: "" })).toEqual({
			ODIN_TEST_TIMEOUT_SCALE: "3",
		});
		expect(localEnv({ ODIN_TEST_TIMEOUT_SCALE: "5" })).toEqual({
			ODIN_TEST_TIMEOUT_SCALE: "5",
		});
	});
});
