// tests/helpers/spawn-log.mjs — a preload (`node --import <this file's URL>`) that writes
// every child_process.spawnSync call of the process to the file ODIN_TEST_SPAWN_LOG
// names, one JSON line `[command, ...args]` each, then runs the call as before. Tests
// use it to count the processes a hook starts; without the variable it does nothing.

import { appendFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const log = process.env.ODIN_TEST_SPAWN_LOG;
if (log) {
	const childProcess = createRequire(import.meta.url)("node:child_process");
	const original = childProcess.spawnSync;
	childProcess.spawnSync = function logged(command, args, ...rest) {
		appendFileSync(log, `${JSON.stringify([command, ...(args ?? [])])}\n`);
		return original.call(this, command, args, ...rest);
	};
	// Named ESM imports of node:child_process see the wrapped function too.
	syncBuiltinESMExports();
}
