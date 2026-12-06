// odin.ts — runs the real `odin` command (bin/odin under node) for the CLI tests and
// parses its one JSON value from stdout.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ODIN = fileURLToPath(new URL("../../bin/odin", import.meta.url));

export type OdinRun = {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
	/** stdout parsed; throws in the test when it is not one JSON value. */
	readonly json: () => Record<string, unknown>;
};

/** `node bin/odin ...args` in `cwd`, with `env` (else this process's environment). */
export const runOdin = (
	args: readonly string[],
	cwd?: string,
	env?: NodeJS.ProcessEnv,
): OdinRun => {
	const res = spawnSync(process.execPath, [ODIN, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 60_000,
		...(env ? { env } : {}),
	});
	return {
		status: res.status,
		stdout: res.stdout,
		stderr: res.stderr,
		json: () => JSON.parse(res.stdout) as Record<string, unknown>,
	};
};
