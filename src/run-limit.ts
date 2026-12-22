// run-limit.ts: how many features `odin run` moves at once in one repository:
// `run.max_features` in `.odin/config.json` of the main checkout (2 when left out), since
// each one starts tests, builds and reviews on the same computer. A feature counts while
//   an `odin run` works in its worktree (it holds the lock there), or
//   a session goes on alone there, whose `odin run` was closed (the process behind it runs).
// One that waits for an answer does not count: it uses nothing.
//
// Two starts at the same moment are looked at one after the other: a start takes its own
// worktree's lock and counts the others inside one lock of the repository
// (`<git-common-dir>/odin/run-start`), held for that moment only.
//
// Importable: maxFeatures, othersAt, startWithin.

import { basename, join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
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

/** `run.max_features` for the repository of `repo`. */
export const maxFeatures = (repo: Home): number => {
	try {
		return loadOdinConfig(mainOf(repo) ?? repo.root).run.max_features;
	} catch (error) {
		if (error instanceof OdinConfigError) throw new Stopped(error.message);
		throw error;
	}
};

const newestOf = (log: RunLog): Newest | null => {
	try {
		return log.newest();
	} catch {
		// A damaged log hides the name, not the lock.
		return null;
	}
};

/** Whether the session of a turn that nobody follows still runs. */
const isAlone = (log: RunLog, newest: Newest | null): boolean => {
	if (newest === null || newest.ended !== null || newest.asked !== null)
		return false;
	const { id, turn, since } = newest.step;
	const [first] = new Stream(join(log.turns, `${id}.${turn}`)).read();
	const pid = pidOf(first?.pid);
	return pid !== null && isRunning(pid, since);
};

type Running = { readonly name: string; readonly detail: string };

const runningAt = (repo: Home, path: string): readonly Running[] => {
	const log = logAt(repo, path);
	const newest = newestOf(log);
	const name = newest?.step.label ?? basename(path);
	if (isFollowed(log))
		return [{ name, detail: `${name}: odin run works in ${path}` }];
	return isAlone(log, newest)
		? [
				{
					name,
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

/** The lock that `take` gives for the worktree of `repo`, when fewer features than
    `limit` are at work in the others; else a Stopped that names them, with the worktree
    left as it was. */
export const startWithin = (
	repo: Home,
	limit: number,
	{
		take,
		sleep,
	}: {
		readonly take: () => Lock;
		readonly sleep: (ms: number) => void;
	},
): Lock => {
	const start = startLock(repo, sleep);
	try {
		const own = take();
		try {
			const others = othersAt(repo);
			if (others.length < limit) return own;
			const names = others.map(({ name }) => name).join(", ");
			const count =
				others.length === 1
					? "1 feature runs"
					: `${others.length} features run`;
			throw new Stopped(
				`${count} already: ${names}; run.max_features allows ${limit}, so nothing was started or sent. Give the same command again when one of them stops`,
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
