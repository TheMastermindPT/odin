// run-limit.ts: how many features `odin run` moves at once in one repository:
// `run.max_features` in `.odin/config.json` of the main checkout (2 when left out), since
// each one starts tests, builds and reviews on the same computer. A feature counts while
//   an `odin run` works in its worktree (it holds the lock there), or
//   a session goes on alone there, whose `odin run` was closed (the process behind it runs).
// One that waits for an answer, or for Claude's usage limit to reset, does not count: it
// uses nothing.
//
// Two starts at the same moment are looked at one after the other: a start takes its own
// worktree's lock and counts the others inside one lock of the repository
// (`<git-common-dir>/odin/run-start`), held for that moment only.
//
// A run that waited for the usage limit takes a place again before it goes on
// (roomWithin), so that the limit holds then too.
//
// Near Claude's weekly usage limit fewer may run (run-week.ts): the limit is then lower
// than `run.max_features`, and may be 0.
//
// Importable: runConfig, maxFeatures, othersAt, startWithin, roomWithin, runningPaths,
// featuresRun.

import { basename, join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
	type RunConfig,
} from "../skills/_shared/odin-config.mjs";
import { takeLock } from "./preserve-lock.ts";
import { pidOf } from "./process-alive.ts";
import { isFollowed, logAt, mainOf, pathsOf } from "./run-fleet.ts";
import { isRunning, Stream } from "./run-host.ts";
import type { Newest, RunLog } from "./run-log.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

type Home = Pick<Repo, "commonDir" | "root">;
type Lock = ReturnType<typeof takeLock>;

/** The `run` settings for the repository of `repo`. */
export const runConfig = (repo: Home): RunConfig => configOf(repo).run;

/** `.odin/config.json` for the repository of `repo`: that of its main checkout. */
export const configOf = (repo: Home): ReturnType<typeof loadOdinConfig> => {
	try {
		return loadOdinConfig(mainOf(repo) ?? repo.root);
	} catch (error) {
		if (error instanceof OdinConfigError) throw new Stopped(error.message);
		throw error;
	}
};

/** `run.max_features` for the repository of `repo`. */
export const maxFeatures = (repo: Home): number => runConfig(repo).max_features;

const newestOf = (log: RunLog): Newest | null => {
	try {
		return log.newest();
	} catch {
		// A damaged log hides the name, not the lock.
		return null;
	}
};

/** Whether `newest` is a turn that neither ended nor asked: its session may still work. */
const isOpenTurn = (newest: Newest | null): newest is Newest =>
	newest !== null && newest.ended === null && newest.asked === null;

/** Whether the session of a turn that nobody follows still runs. */
const isAlone = (log: RunLog, newest: Newest | null): boolean => {
	if (!isOpenTurn(newest)) return false;
	const { id, turn, since } = newest.step;
	const [first] = new Stream(join(log.turns, `${id}.${turn}`)).read();
	const pid = pidOf(first?.pid);
	return pid !== null && isRunning(pid, since);
};

/** Whether the run in `log`'s folder waits for Claude's usage limit: it uses nothing. */
const isWaiting = (log: RunLog): boolean =>
	(log.pausedUntil() ?? 0) > Date.now();

type Running = {
	readonly name: string;
	readonly path: string;
	readonly detail: string;
};

const runningAt = (repo: Home, path: string): readonly Running[] => {
	const log = logAt(repo, path);
	const newest = newestOf(log);
	const name = newest?.step.label ?? basename(path);
	if (isFollowed(log))
		return isWaiting(log)
			? []
			: [{ name, path, detail: `${name}: odin run works in ${path}` }];
	return isAlone(log, newest)
		? [
				{
					name,
					path,
					detail: `${name}: its session goes on in ${path}, and no odin run follows it`,
				},
			]
		: [];
};

/** The features at work in the other worktrees than that of `repo`. */
export const othersAt = (repo: Home): readonly Running[] =>
	pathsOf(repo)
		.filter((path) => cycleShardId(path) !== cycleShardId(repo.root))
		.flatMap((path) => runningAt(repo, path));

/** The worktrees, other than that of `repo`, where a feature is at work now. */
export const runningPaths = (repo: Home): readonly string[] =>
	othersAt(repo).map(({ path }) => path);

const WAIT_MS = 30_000;
const LOOK_MS = 100;

/** The repository's start lock, once no other start has it. */
const startLock = (repo: Home, sleep: (ms: number) => void): Lock => {
	const root = join(repo.commonDir, "odin", "run-start");
	for (let waited = 0; ; waited += LOOK_MS) {
		try {
			return takeLock({ root }, new Date(), "odin run (start)");
		} catch (error) {
			if (waited >= WAIT_MS)
				throw new Stopped(
					error instanceof Error ? error.message : String(error),
					[`lock: ${root}/lock (delete it only when no odin run starts)`],
				);
			sleep(LOOK_MS);
		}
	}
};

/** `1 feature runs`, `2 features run`. */
export const featuresRun = (count: number): string =>
	count === 1 ? "1 feature runs" : `${count} features run`;

/** Why nothing starts beside `others`: `why` names the setting that says so, and `until`
    from when on one may start that allows none now. */
const fullText = (
	others: readonly Running[],
	why: string,
	until: string | null,
): string => {
	if (until !== null)
		return `nothing new may start now: ${why}, so nothing was started or sent. Give the same command again from ${until} on`;
	const names = others.map(({ name }) => name).join(", ");
	return `${featuresRun(others.length)} already: ${names}; ${why}, so nothing was started or sent. Give the same command again when one of them stops`;
};

/** The lock that `take` gives for the worktree of `repo`, when fewer features than
    `limit` are at work in the others; else a Stopped that names them, with the worktree
    left as it was. `why` and `until`: see fullText. */
export const startWithin = (
	repo: Home,
	limit: number,
	{
		take,
		sleep,
		why = `run.max_features allows ${limit}`,
		until = null,
	}: {
		readonly take: () => Lock;
		readonly sleep: (ms: number) => void;
		readonly why?: string;
		readonly until?: string | null;
	},
): Lock => {
	const start = startLock(repo, sleep);
	try {
		const own = take();
		try {
			const others = othersAt(repo);
			if (others.length < limit) return own;
			throw new Stopped(
				fullText(others, why, until),
				others.map(({ detail }) => detail),
			);
		} catch (error) {
			own.release();
			throw error;
		}
	} finally {
		start.release();
	}
};

/** True, after `claim` ran, when fewer features than `limit` are at work in the other
    worktrees of `repo`: looked at under the start lock, so that two runs that go on at
    once do not both take the last place. */
export const roomWithin = (
	repo: Home,
	limit: number,
	{
		claim,
		sleep,
	}: { readonly claim: () => void; readonly sleep: (ms: number) => void },
): boolean => {
	const start = startLock(repo, sleep);
	try {
		if (othersAt(repo).length >= limit) return false;
		claim();
		return true;
	} finally {
		start.release();
	}
};
