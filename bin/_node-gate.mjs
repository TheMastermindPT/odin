// _node-gate.mjs — bin/odin's check of the running Node.js, before it loads src/cli.ts.
// Odin's CLI is TypeScript that Node strips, so it needs Node MIN_NODE_MAJOR or newer
// with type stripping on (the rule doctor's node check reads, skills/_shared/node-floor.mjs).
//
// When the running Node is too old:
//   - with ODIN_NODE_BIN set, the same script and arguments run once more under that
//     binary (no shell, stdio inherited), marked ODIN_NODE_REEXEC=1 so the child never
//     hands off again, and odin exits with the child's status;
//   - otherwise, or when that binary cannot be started, or when this run is already the
//     hand-off, odin prints one contract-1 broken envelope (docs: src/contract.ts) on
//     stdout and exits 2, naming why.
//
// Plain JavaScript that Node 18 can parse: it runs before type stripping is known.
//
// Importable: nodeGate. Pure but for the injected spawn.

import { spawnSync } from "node:child_process";
import {
	MIN_NODE_MAJOR,
	meetsNodeFloor,
} from "../skills/_shared/node-floor.mjs";

/** The one broken envelope bin/odin prints when it cannot run here. */
const refusal = (version, why) => {
	const summary = `odin needs Node ${MIN_NODE_MAJOR} or newer with type stripping (found v${version}); install it, or set ODIN_NODE_BIN to a Node ${MIN_NODE_MAJOR} binary`;
	const envelope = {
		contract: 1,
		command: "odin",
		status: "broken",
		verdict: "broken",
		summary,
		data: null,
		diagnostics: [`broken: ${summary}`, ...(why ? [why] : [])],
	};
	return { run: false, exitCode: 2, stdout: `${JSON.stringify(envelope)}\n` };
};

/** Run odin here (`{ run: true }`), or exit with `exitCode` after printing `stdout`.
    `version` and `typescript` are process.versions.node and
    process.features.typescript; `argv` is the script and its arguments. */
export const nodeGate = ({
	version,
	typescript,
	env,
	argv,
	spawn = spawnSync,
}) => {
	if (meetsNodeFloor(version) && typescript) return { run: true };
	const bin = env.ODIN_NODE_BIN;
	if (!bin) return refusal(version);
	if (env.ODIN_NODE_REEXEC === "1")
		return refusal(
			version,
			`ODIN_NODE_BIN ${bin} is also too old (Node v${version}, type stripping ${typescript || "off"})`,
		);
	const child = spawn(bin, argv, {
		stdio: "inherit",
		env: { ...env, ODIN_NODE_REEXEC: "1" },
	});
	if (child.error)
		return refusal(
			version,
			`cannot start ODIN_NODE_BIN ${bin}: ${child.error.message}`,
		);
	return { run: false, exitCode: child.status ?? 2, stdout: "" };
};
