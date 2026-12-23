// suite-log.ts: the writer of the full-suite run record (skills/_shared/suite-runs.mjs owns
// its shape and its reader). `odin queue` (queue-command.ts) takes the git state of its
// folder just before the command starts (startRun) and appends one line when the command
// ends with an exit code (recordRun): the command's words, its folder, HEAD and whether a
// tracked file had uncommitted changes at both times, the start and end time, the exit
// code, and whether it was the configured full suite run from the top folder. A run outside
// any git work tree is not recorded. A command that was stopped or never started is no
// finished run.
//
// The line goes through shard-line.mjs appendShardLine: one append-mode write, never a read,
// so concurrent queues never split each other's lines. recordRun never throws: it returns
// null, or a diagnostic for the queue to say on stderr; the command's exit code stays its
// own.
//
// Importable: startRun, recordRun, RunStart.

import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { appendShardLine } from "../skills/_shared/shard-line.mjs";
import {
	type GitState,
	gitStateAt,
	isSuiteCommand,
	SUITE_RUNS_SCHEMA,
	suiteRunsFile,
} from "../skills/_shared/suite-runs.mjs";

/** The git state and time a run started with. */
export type RunStart = {
	readonly state: GitState;
	readonly started: string;
};

type Finished = {
	readonly cwd: string;
	readonly command: readonly string[];
	readonly exit: number;
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The git state of `cwd` now, and the time; never throws. */
export const startRun = (cwd: string): RunStart => {
	const started = new Date().toISOString();
	try {
		return { state: gitStateAt(cwd), started };
	} catch {
		return { state: null, started };
	}
};

/** True when `command` is the configured suite of the work tree at `worktree`, run from
    its top folder; a config that cannot be read is told to `note`. */
const isSuiteRun = (
	worktree: string,
	cwd: string,
	command: readonly string[],
	note: (line: string) => void,
): boolean => {
	try {
		const suite = loadOdinConfig(worktree).suite.command;
		return cwd === worktree && isSuiteCommand(command, suite);
	} catch (error) {
		note(`the run is not counted as the full suite: ${messageOf(error)}`);
		return false;
	}
};

const lineOf = (
	start: RunStart & { readonly state: NonNullable<GitState> },
	end: GitState,
	{ cwd, command, exit }: Finished,
	note: (line: string) => void,
) => {
	const { worktree } = start.state;
	const folder = realPosix(cwd);
	return {
		schema: SUITE_RUNS_SCHEMA,
		command,
		cwd: folder,
		worktree,
		commit: start.state.commit,
		commit_at_end: end?.commit ?? null,
		dirty: start.state.dirty || end === null || end.dirty,
		suite: isSuiteRun(worktree, folder, command, note),
		started: start.started,
		ended: new Date().toISOString(),
		exit,
	};
};

/** Appends the line of a finished run (see the header): null, or what went wrong. */
export const recordRun = (
	start: RunStart,
	finished: Finished,
): string | null => {
	const { state } = start;
	if (state === null) return null;
	const notes: string[] = [];
	const file = suiteRunsFile(state.commonDir);
	try {
		const end = gitStateAt(finished.cwd);
		appendShardLine(
			file,
			lineOf({ ...start, state }, end, finished, (n) => notes.push(n)),
		);
	} catch (error) {
		notes.push(`run not recorded: cannot write ${file} (${messageOf(error)})`);
	}
	return notes.length === 0 ? null : notes.join("; ");
};
