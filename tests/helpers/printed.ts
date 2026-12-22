// printed.ts: what code run in this process prints while it runs. A hook or command run
// as a real process would put it in front of its JSON, where it breaks the JSON; a test
// that calls the code here has to see it too.

import { format } from "node:util";
import { runCli } from "../../src/cli.ts";

/** `run()`'s value, and everything it wrote to stdout or with console.log, in order. */
export const printedDuring = <T>(
	run: () => T,
): { value: T; printed: string } => {
	const parts: string[] = [];
	const write = process.stdout.write;
	const log = console.log;
	process.stdout.write = ((chunk: string | Uint8Array) => {
		parts.push(
			typeof chunk === "string" ? chunk : Buffer.from(chunk).toString(),
		);
		return true;
	}) as typeof process.stdout.write;
	console.log = (...args: unknown[]) => {
		parts.push(`${format(...args)}\n`);
	};
	try {
		return { value: run(), printed: parts.join("") };
	} finally {
		process.stdout.write = write;
		console.log = log;
	}
};

/** `odin ...args` in this process, as bin/odin prints it: whatever the command printed
    on the way, then its JSON. */
export const odinHere = (
	args: readonly string[],
	cwd: string,
): { text: string; exitCode: number } => {
	const { value, printed } = printedDuring(() => runCli(args, { cwd }));
	return { text: `${printed}${value.text}`, exitCode: value.exitCode };
};
