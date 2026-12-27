// run-suite.ts: the full suite as a step of `odin run` (run-step.ts): `odin queue -- <suite>`,
// which keeps the record that `odin next` reads. It runs in a process of its own with its
// output on stderr: the queue gives stdout to the suite, and that of `odin run` holds one
// envelope.
//
// Importable: suiteRun.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { type Command, schema } from "./contract.ts";
import { nightLimit } from "./queue-limit.ts";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));

export const suiteRun: Command = {
	name: "queue",
	summary: "Run the full suite.",
	usage: "odin queue -- <suite command>",
	judges: false,
	dataSchema: schema.null(),
	run: (args, { cwd }) => {
		const { status } = spawnSync(
			process.execPath,
			[ODIN, "queue", ...nightLimit(cwd), ...args],
			{ cwd, stdio: ["ignore", 2, 2] },
		);
		const summary =
			status === 0
				? "the full suite passed"
				: `the full suite did not pass: exit ${status ?? "unknown"}`;
		return status === 0
			? { status: "ok", exitCode: 0, summary, data: null }
			: { status: "broken", summary };
	},
};
