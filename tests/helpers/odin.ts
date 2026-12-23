// odin.ts — runs the real `odin` command (bin/odin under node) for the CLI tests and
// parses its one JSON value from stdout.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scaled } from "./timeout.mjs";

export const ODIN = fileURLToPath(new URL("../../bin/odin", import.meta.url));

export type OdinRun = {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
	/** stdout parsed; throws in the test when it is not one JSON value, and says how the
	    run ended when it is empty. */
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
		timeout: scaled(60_000),
		...(env ? { env } : {}),
	});
	const parsed = (): Record<string, unknown> => {
		if (!res.stdout)
			throw new Error(
				`odin ${args.join(" ")} printed nothing: status ${res.status}, signal ${res.signal}, error ${res.error?.message ?? "none"}, stderr: ${res.stderr}`,
			);
		return JSON.parse(res.stdout);
	};
	return {
		status: res.status,
		stdout: res.stdout,
		stderr: res.stderr,
		json: parsed,
	};
};
