// budgeted-tests.mjs — runs test files one process each until a time budget is spent, for
// check-push.mjs.
//
// One process per file is what makes the budget exact: a single Vitest run cannot be told
// to start no new file without also cutting the running ones short.
//
// Importable: runWithinBudget, startProcess.

import { spawn } from "node:child_process";

/** Test files that run at once: the machine is shared. */
const SLOTS = 2;

/** Runs `command` and resolves, never rejects, to a spawnSync-shaped
    `{ status, signal, error, output }`, with stdout and stderr joined in `output`. */
export function startProcess(command, args, options) {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			...options,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr])
			stream.setEncoding("utf-8").on("data", (text) => {
				output += text;
			});
		child.on("error", (error) => resolve({ status: null, error, output }));
		child.on("close", (status, signal) => resolve({ status, signal, output }));
	});
}

/** Runs `files` in order through `run(file)`, two at once, and starts none once `budget`
    ms have passed on `now`; a running one finishes. Resolves to what each run gave, in
    the order they ended (`results`), and the files never started (`notRun`). */
export async function runWithinBudget({ files, budget, now, run }) {
	const started = now();
	const waiting = [...files];
	const results = [];
	const slot = async () => {
		while (waiting.length > 0 && now() - started < budget)
			results.push(await run(waiting.shift()));
	};
	await Promise.all(Array.from({ length: SLOTS }, slot));
	return { results, notRun: waiting };
}
