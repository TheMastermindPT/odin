// test-local.mjs — `pnpm test:local`: the full test run for a busy developer machine.
//
// The same run as `pnpm test` (it also writes the report `pnpm test:rerun-failed`
// reads), with every scaled time limit stretched: ODIN_TEST_TIMEOUT_SCALE=3 unless the
// variable is already set (see tests/helpers/timeout.mjs). CI runs `pnpm test`, which
// keeps a scale of 1. The exit code is Vitest's.
//
//   node scripts/dev/test-local.mjs [extra vitest args]...

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LAST_RUN_REPORT } from "./rerun-failed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const LOCAL_SCALE = "3";

/** The environment of a local run: `env` with the timeout scale defaulted to 3. */
export const localEnv = (env) => ({
	...env,
	ODIN_TEST_TIMEOUT_SCALE: env.ODIN_TEST_TIMEOUT_SCALE || LOCAL_SCALE,
});

function main(extraArgs) {
	const env = localEnv(process.env);
	process.stdout.write(
		`test:local: ODIN_TEST_TIMEOUT_SCALE=${env.ODIN_TEST_TIMEOUT_SCALE}\n`,
	);
	const run = spawnSync(
		process.execPath,
		[
			VITEST,
			"run",
			"--reporter=default",
			"--reporter=json",
			`--outputFile.json=${LAST_RUN_REPORT}`,
			...extraArgs,
		],
		{ cwd: ROOT, env, stdio: "inherit" },
	);
	if (run.error) {
		process.stderr.write(
			`test:local: broken: vitest could not start: ${run.error.message}\n`,
		);
		return 2;
	}
	return run.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	process.exitCode = main(process.argv.slice(2));
}
