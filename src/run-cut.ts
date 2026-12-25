// run-cut.ts: the process beside an `odin run --log <file>` (run-copy.ts). The run holds
// the other end of its stdin, which closes when the run is gone, however it ended. Then it
// writes what the run told it that it could not write; or, when the log has no end line,
// that the run was cut off, and whether a session goes on. While the log cannot be used,
// such as when a reader locks it, it tries again for RETRY_MS.
// It has the run's own handle of the log, LOG, and never opens the path, which is an
// argument only for whoever looks at the processes. run-copy.ts calls it with `start`: it
// starts itself again, detached, and ends at once. So it is no descendant of the run, and a
// terminal or an agent that stops the run's whole process tree does not stop it too.
// What comes on stdin is lines of JSON (Told); none when the run was cut off before it knew
// its worktree.

import { spawn } from "node:child_process";
import { fstatSync, readSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CUT_OFF, END, type Told, type Where, Writer } from "./run-copy.ts";
import { type Newest, RunLog } from "./run-log.ts";

const LOG = 3;
const RETRY_MS = 30_000;
/** Longer than an end line. */
const TAIL = 64;

/** The pipe and the log come as 3 and 4 (run-copy.ts), and go on as stdin and LOG. */
const startAgain = (file: string): void => {
	const self = fileURLToPath(import.meta.url);
	spawn(process.execPath, [self, "wait", file], {
		detached: true,
		stdio: [3, "ignore", "ignore", 4],
		windowsHide: true,
	}).unref();
};

type AllTold = Partial<Where & { exitCode: number; owed: string }>;

/** What the run said on stdin until it was gone. A line that it did not finish counts as
    not said. */
const toldUntilGone = async (): Promise<AllTold> => {
	let told = "";
	try {
		for await (const part of process.stdin.setEncoding("utf-8")) told += part;
	} catch {
		// A pipe that broke is a run that is gone.
	}
	const lines = told.split("\n").slice(0, -1);
	return Object.assign({}, ...lines.map((line) => JSON.parse(line) as Told));
};

/** Does `work`, again and again while it throws, for RETRY_MS. */
const retried = async <T>(work: () => T): Promise<T> => {
	const until = Date.now() + RETRY_MS;
	for (;;) {
		try {
			return work();
		} catch (error) {
			if (Date.now() > until) throw error;
			await setTimeout(200);
		}
	}
};

/** The turn that no run saw the end of, or null. */
const atWork = (repo: Where["repo"]): Newest | null => {
	try {
		const newest = new RunLog(repo).newest();
		return newest?.ended === null && newest.asked === null ? newest : null;
	} catch {
		// A damaged record: the next run says so.
		return null;
	}
};

const whatNext = ({ repo, goOn }: Partial<Where>): string => {
	if (repo === undefined) return "give the same command again";
	const turn = atWork(repo);
	if (turn === null) return `run ${goOn} again to go on`;
	const { label, stage } = turn.step;
	return `the session of ${label} ${stage} goes on. Run ${goOn} again to follow it`;
};

/** Why the log has no end, and the end. A run that told its code was not cut off, but the
    text it owed did not get here. */
const lastLines = ({ exitCode, ...where }: AllTold): string =>
	exitCode === undefined
		? `the run was cut off (Ctrl+C, a closed window or a kill); ${whatNext(where)}\n${END} ${CUT_OFF}\n`
		: `the last text of the run is missing here: it could not be written\n${END} ${exitCode}\n`;

/** The last lines that the log still needs; none when it has its end. */
const missing = (told: AllTold): string => {
	const { size } = fstatSync(LOG);
	const tail = Buffer.alloc(Math.min(size, TAIL));
	readSync(LOG, tail, 0, tail.length, size - tail.length);
	const text = tail.toString("utf-8");
	if (new RegExp(`\\n${END} \\d+\\n$`).test(text)) return "";
	const before = text === "" || text.endsWith("\n") ? "" : "\n";
	return `${before}${lastLines(told)}`;
};

const [, , how = "", file = ""] = process.argv;
if (how === "start") startAgain(file);
else {
	const told = await toldUntilGone();
	const last =
		told.owed === undefined
			? Buffer.from(await retried(() => missing(told)))
			: Buffer.from(told.owed, "base64");
	const writer = new Writer(LOG, last);
	await retried(() => writer.write());
}
