// tests/helpers/tree-runner.mjs — a fake runner with a grandchild, for the tests that a
// timeout takes a runner's whole process tree down.
//
// The grandchild writes `marker` `delayMs` after it starts; with `flood` it first prints
// that many bytes to the stdout it shares with the runner. The runner waits on it
// forever. On Windows the runner is cmd.exe, not node: a node process puts its children
// in a job that dies with it, so a node runner would hide a missing tree kill there.

import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** `{ command, args, env }` of a runner in `dir` whose grandchild writes `marker`. */
export function treeRunner(dir, marker, delayMs, { flood = 0 } = {}) {
	const grandchild = join(dir, "grandchild.cjs");
	writeFileSync(
		grandchild,
		[
			'const { writeFileSync } = require("node:fs");',
			`if (${flood} > 0) writeFileSync(1, "x".repeat(${flood}));`,
			`setTimeout(() => writeFileSync(${JSON.stringify(marker)}, "late"), ${delayMs});`,
		].join("\n"),
	);
	if (process.platform === "win32") {
		// cmd.exe expands the variables before it parses the line, so their quotes hold
		// paths with spaces together.
		return {
			command: process.env.ComSpec || "cmd.exe",
			args: ["/d", "/c", "%ODIN_TREE_NODE% %ODIN_TREE_SCRIPT%"],
			env: {
				ODIN_TREE_NODE: `"${process.execPath}"`,
				ODIN_TREE_SCRIPT: `"${grandchild}"`,
			},
		};
	}
	const runner = join(dir, "runner.cjs");
	writeFileSync(
		runner,
		[
			'const { spawn } = require("node:child_process");',
			`spawn(process.execPath, [${JSON.stringify(grandchild)}], { stdio: ${flood > 0 ? '"inherit"' : '"ignore"'} });`,
			"setInterval(() => {}, 1000);",
		].join("\n"),
	);
	return { command: process.execPath, args: [runner], env: {} };
}
