// rerun-failed.mjs — `pnpm test:rerun-failed`: re-run only the test files that failed in
// the last full `pnpm test` run.
//
// Vitest's `run` mode has no "failed only" switch (watch mode's `f` key is interactive),
// so `pnpm test` also writes Vitest's JSON report to LAST_RUN_REPORT, and this script
// reads it and hands the failed files to `vitest run`. Re-running does not rewrite the
// report: it always names the last full run.
//
// Exit codes: Vitest's own when it runs; 0 when the last run had no failed file;
// 2 (with a `test:rerun-failed: broken: ...` line) when there is no report, the report
// cannot be read, or the last run failed outside any test file — never a quiet
// "nothing failed".
//
//   node scripts/dev/rerun-failed.mjs [extra vitest args]...

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
/** Where `pnpm test` writes the report (the `--outputFile.json` in package.json). */
export const LAST_RUN_REPORT = "node_modules/.cache/odin-tests/last-run.json";

const toPosix = (path) => path.replaceAll("\\", "/");

/** The failed test files of one Vitest JSON report, relative to `root` with `/`:
    `{ files }`, or `{ broken }` with a detail when the report is not a Vitest report or
    says the run failed while no file did (an error outside the tests). */
export function failedFilesOf(report, root) {
	if (!Array.isArray(report?.testResults))
		return {
			broken: "the report has no testResults (not a Vitest JSON report)",
		};
	const files = report.testResults
		.filter((result) => result.status === "failed")
		.map((result) =>
			toPosix(
				isAbsolute(result.name) ? relative(root, result.name) : result.name,
			),
		);
	if (files.length === 0 && report.success === false) {
		return {
			broken:
				"the last run failed outside any test file (an unhandled error?): run `pnpm test` again and read its output",
		};
	}
	return { files };
}

/** What to do with the report at `reportPath`: `{ files }` to re-run, or `{ broken }`. */
export function readLastRun(reportPath, root) {
	let text;
	try {
		text = readFileSync(reportPath, "utf-8");
	} catch (error) {
		if (error.code === "ENOENT") {
			return {
				broken: `no report from a previous full run at ${LAST_RUN_REPORT}: run \`pnpm test\` first`,
			};
		}
		return { broken: `cannot read ${LAST_RUN_REPORT}: ${error.message}` };
	}
	try {
		return failedFilesOf(JSON.parse(text), root);
	} catch {
		return {
			broken: `${LAST_RUN_REPORT} is not valid JSON (an interrupted run?): run \`pnpm test\` again`,
		};
	}
}

function main(extraArgs) {
	const last = readLastRun(join(ROOT, LAST_RUN_REPORT), ROOT);
	if (last.broken) {
		process.stderr.write(`test:rerun-failed: broken: ${last.broken}\n`);
		return 2;
	}
	if (last.files.length === 0) {
		process.stdout.write(
			"test:rerun-failed: the last full run had no failed test file; nothing to re-run\n",
		);
		return 0;
	}
	process.stdout.write(
		`test:rerun-failed: re-running ${last.files.length} file(s) that failed last time:\n${last.files.map((file) => `  ${file}\n`).join("")}`,
	);
	const run = spawnSync(
		process.execPath,
		[VITEST, "run", ...last.files, ...extraArgs],
		{ cwd: ROOT, stdio: "inherit" },
	);
	if (run.error) {
		process.stderr.write(
			`test:rerun-failed: broken: vitest could not start: ${run.error.message}\n`,
		);
		return 2;
	}
	return run.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = main(process.argv.slice(2));
}
