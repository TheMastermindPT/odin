// ast-grep-run.ts: the one place Odin's ratchet rules launch ast-grep, through
// skills/_shared/spawn-tool.mjs (no shell; a Windows .cmd shim gets every argument
// escaped). The callers pass read-only argument lists only: `scan -c <sgconfig>` and
// `test -c <sgconfig>`, rules always by file. A mutate flag (`-U`, `--update-all`,
// `-i`, `--interactive`, `-r`, `--rewrite`) is refused before anything runs, and so is an
// argument holding a newline, which cmd.exe would cut (ast-grep-safe.mjs).
//   missing   ast-grep is not on PATH (the launch failed with ENOENT)
//   ran       it ran to an exit status: its stdout and stderr
// Any other launch problem (a timeout, a kill, a refused argument) throws.
//
// Importable: runAstGrep, firstLine, and the AstGrepRun type.

import { checkReadOnly } from "../skills/_shared/ast-grep-safe.mjs";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";

export type AstGrepRun =
	| { readonly kind: "missing" }
	| {
			readonly kind: "ran";
			readonly status: number;
			readonly stdout: string;
			readonly stderr: string;
	  };

const TIMEOUT_MS = 300_000;
const MAX_OUTPUT = 256 * 1024 * 1024;

/** The first non-blank line of `text`, trimmed; "" when there is none. */
export const firstLine = (text: string): string =>
	text
		.split("\n")
		.map((line) => line.trim())
		.find(Boolean) ?? "";

/** `ast-grep <args>` in `cwd`, read-only. */
export const runAstGrep = (
	args: readonly string[],
	cwd: string,
): AstGrepRun => {
	checkReadOnly(args);
	const res = spawnToolSync("ast-grep", args, {
		cwd,
		encoding: "utf-8",
		timeout: TIMEOUT_MS,
		maxBuffer: MAX_OUTPUT,
		windowsHide: true,
	});
	const code = (res.error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ENOENT") return { kind: "missing" };
	if (res.error)
		throw new Error(`ast-grep could not run (${code ?? res.error.message})`);
	if (res.status === null)
		throw new Error(`ast-grep was stopped by ${String(res.signal)}`);
	return {
		kind: "ran",
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
};
