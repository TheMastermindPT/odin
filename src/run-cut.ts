// run-cut.ts: the process beside an `odin run --log <file>` (run-copy.ts). The run holds
// the other end of its stdin, which closes when the run is gone, however it ended. When
// the log then has no end line, this process writes it, and says whether a session goes on.
// run-copy.ts calls it with `start` before the file and the id of the run: it starts itself
// again, detached, and ends at once. So it is no descendant of the run, and a terminal or
// an agent that stops the run's whole process tree does not stop it too. Only a stop of
// every process of the user, or of the computer, leaves a log without its end.
// What comes on stdin is one JSON value, a Where; nothing when the run was cut off before
// it knew its worktree.

import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CUT_OFF, END, hasEnd, isLogOf, type Where } from "./run-copy.ts";
import { type Newest, RunLog } from "./run-log.ts";

const startAgain = (file: string, id: string): void => {
	const self = fileURLToPath(import.meta.url);
	spawn(process.execPath, [self, file, id], {
		detached: true,
		stdio: ["inherit", "ignore", "ignore"],
		windowsHide: true,
	}).unref();
};

/** What the run said on stdin until it was gone. */
const toldUntilGone = async (): Promise<string> => {
	let told = "";
	try {
		for await (const part of process.stdin.setEncoding("utf-8")) told += part;
	} catch {
		// A pipe that broke is a run that is gone.
	}
	return told;
};

/** The turn that no run saw the end of, or null. */
const atWork = ({ repo }: Where): Newest | null => {
	try {
		const newest = new RunLog(repo).newest();
		return newest?.ended === null && newest.asked === null ? newest : null;
	} catch {
		// A damaged record: the next run says so.
		return null;
	}
};

const whatNext = (told: string): string => {
	if (told === "") return "give the same command again";
	const where = JSON.parse(told) as Where;
	const turn = atWork(where);
	if (turn === null) return `run ${where.goOn} again to go on`;
	const { label, stage } = turn.step;
	return `the session of ${label} ${stage} goes on. Run ${where.goOn} again to follow it`;
};

const endLog = (file: string, id: string, told: string): void => {
	const text = readFileSync(file, "utf-8");
	if (!isLogOf(text, { id }) || hasEnd(text)) return;
	const line = `the run was cut off (Ctrl+C, a closed window or a kill); ${whatNext(told)}`;
	const before = text.endsWith("\n") ? "" : "\n";
	appendFileSync(file, `${before}${line}\n${END} ${CUT_OFF}\n`);
};

const [, , first = "", second = "", third = ""] = process.argv;
if (first === "start") startAgain(second, third);
else endLog(first, second, await toldUntilGone());
