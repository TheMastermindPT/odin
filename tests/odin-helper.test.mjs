// tests/odin-helper.test.mjs: what tests/helpers/odin.ts says when the spawned `odin`
// prints nothing. Without it a test fails with "Unexpected end of JSON input" and no
// word on why the program ended.

import { afterEach, describe, expect, it, vi } from "vitest";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
afterEach(() => vi.unstubAllEnvs());

describe("runOdin when stdout is empty", () => {
	it(
		"names the exit status and shows stderr",
		() => {
			const env = { ...process.env, NODE_OPTIONS: "--no-such-flag" };
			const run = runOdin(["--help"], undefined, env);
			expect(run.stdout).toBe("");
			expect(() => run.json()).toThrow(
				/printed nothing: status [1-9]\d*, .*stderr: .*--no-such-flag/s,
			);
		},
		TIMEOUT,
	);

	it(
		"names the signal and the spawn error of a run killed at its time limit, which follows the timeout scale",
		() => {
			vi.stubEnv("ODIN_TEST_TIMEOUT_SCALE", "0.00001");
			const run = runOdin(["--help"]);
			expect(() => run.json()).toThrow(/signal SIGTERM.*ETIMEDOUT/s);
		},
		TIMEOUT,
	);
});
