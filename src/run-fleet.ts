// run-fleet.ts: what the run logs (run-log.ts) of all worktrees of a repository say, and
// which session an answer may go to. Nothing is stored here: the logs are the only record.
// A worktree that is there is one of
//   open      its newest turn asked, and no later one reached its session;
//   working   its newest turn has no end yet, and an `odin run` follows it;
//   unknown   its log cannot be read, or nobody follows that turn, so it may have asked;
//   idle      no session, or one that ended without a question.
// What a log keeps of a worktree that is not there (removed, moved, made again at the same
// path, or on a drive that is away) is out of reach: it is shown, and blocks nothing.
// An answer goes to the turn its id names (`--answer-to`), or, with no id, to the one open
// question. Anything else is a Stopped, before anything is sent: an answered question, an
// unknown id, or one that cannot be told. run.ts calls checkAnswer under the lock of the
// worktree, so of two callers with one question only the first is let through.
//
// Importable: fleetOf, pathsOf, mainOf, logAt, isFollowed, isCutOff, noteStopped, goneLogs,
// worktreeOf, checkAnswer, questionId, QuestionId, Place, Gone.

import { existsSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { isLockHeld, isLockLeft } from "./preserve-lock.ts";
import {
	LOG_NAME,
	type Newest,
	RunLog,
	readLog,
	type Step,
} from "./run-log.ts";
import { writeJson } from "./run-overlap-file.ts";
import { gitDirOf } from "./run-place.ts";
import { answerWith, idOf } from "./run-show.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

type Home = Pick<Repo, "commonDir" | "root">;

type State =
	| { readonly kind: "open"; readonly turn: Newest; readonly asked: string }
	| { readonly kind: "working"; readonly turn: Newest }
	| { readonly kind: "unknown"; readonly why: string }
	| { readonly kind: "idle" };

/** A worktree that is there, and what its log says. */
export type Place = { readonly path: string; readonly state: State };

/** A log with a turn that is out of reach, or (null) one that cannot be read. */
export type Gone = { readonly folder: string; readonly turn: Newest | null };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const ID = /^([0-9a-f][0-9a-f-]{7,35})\.([1-9]\d{0,8})$/;

/** The id of a question (run-show.ts idOf), read. */
export type QuestionId = {
	/** As it was given. */
	readonly text: string;
	/** The start of the session's id, or all of it. */
	readonly session: string;
	readonly turn: number;
};

/** The id that `text` gives, or null when it has no such form. */
export const questionId = (text: string): QuestionId | null => {
	const [, session, turn] = ID.exec(text) ?? [];
	return session === undefined ? null : { text, session, turn: Number(turn) };
};

const isNamed =
	({ session, turn }: QuestionId) =>
	({ step }: Newest): boolean =>
		step.id.startsWith(session) && step.turn === turn;

const nameOf = ({ label, stage }: Step): string => `${label} ${stage}`;

/** Whether `turn` was left without an end, or with a question. */
const isLeft = (turn: Newest | undefined): turn is Newest =>
	turn !== undefined && turn.ended === null;

/** What to say of a turn with no end that no run follows: it may have asked. */
const unfollowed = (step: Step, path: string): string =>
	`cannot tell whether ${nameOf(step)} has asked something, since no odin run follows its session; run odin run in ${path}`;

/** Whether an `odin run` works in the worktree of `log` now. */
export const isFollowed = (log: RunLog): boolean => isLockHeld(log, new Date());

/** In the run's folder: the last `odin run` there was stopped with Ctrl+C while it waited,
    and could still end in order. One that was stopped at once leaves its lock. */
const STOPPED_FILE = "stopped.json";

/** Notes how the run in the worktree of `log` ended: `end`, its result, or null when it
    starts. Only one that Ctrl+C stopped leaves a mark. */
export const noteStopped = ({ root }: RunLog, end: object | null): void => {
	const { data } = Object(end) as { readonly data?: unknown };
	const isStopped = Object(data).stopped === "interrupted";
	if (isStopped) writeJson(root, STOPPED_FILE, { at: new Date() });
	else rmSync(join(root, STOPPED_FILE), { force: true });
};

/** Whether the last `odin run` in the worktree of `log` was stopped from outside: the
    developer may have wanted that, so only they start it again. */
export const isCutOff = (log: RunLog): boolean =>
	isLockLeft(log, new Date()) || existsSync(join(log.root, STOPPED_FILE));

const stateIn = (path: string, log: RunLog): State => {
	// Looked at before and after the log is read: a run may start or end in between.
	const wasFollowed = isFollowed(log);
	const turn = log.newest();
	if (turn === null || turn.ended !== null) return { kind: "idle" };
	if (turn.asked !== null) return { kind: "open", turn, asked: turn.asked };
	if (wasFollowed || isFollowed(log)) return { kind: "working", turn };
	return { kind: "unknown", why: unfollowed(turn.step, path) };
};

export const logAt = ({ commonDir }: Home, path: string): RunLog =>
	new RunLog({ commonDir, root: path, gitDir: gitDirOf(path) });

/** The worktrees of the repository that are there. One that git still lists may be on a
    drive that is away. */
export const pathsOf = ({ root }: Home): readonly string[] =>
	listWorktrees(root)
		.filter(({ bare, path }) => !bare && existsSync(path))
		.map(({ path }) => path);

/** The main checkout, or null when the repository is bare. Git lists it first. */
export const mainOf = ({ root }: Pick<Home, "root">): string | null => {
	const [first] = listWorktrees(root);
	return first === undefined || first.bare ? null : first.path;
};

/** Every worktree of the repository that is there, with what its log says now. */
export const fleetOf = (repo: Home): readonly Place[] =>
	pathsOf(repo).map((path) => {
		try {
			return { path, state: stateIn(path, logAt(repo, path)) };
		} catch (error) {
			return { path, state: { kind: "unknown", why: messageOf(error) } };
		}
	});

/** What the log in `folder` of no worktree that is there keeps. */
const strayIn = (folder: string): readonly Gone[] => {
	try {
		const { turns, damaged } = readLog(join(folder, LOG_NAME));
		if (damaged !== null) return [{ folder, turn: null }];
		const turn = turns.at(-1);
		return isLeft(turn) ? [{ folder, turn }] : [];
	} catch {
		return [{ folder, turn: null }];
	}
};

/** What the worktree at `path` keeps of a former one there. A log that cannot be read is
    its own row of fleetOf. */
const formerAt = (repo: Home, path: string): readonly Gone[] => {
	try {
		const log = logAt(repo, path);
		const turn = log.read().former.at(-1);
		return isLeft(turn) ? [{ folder: log.root, turn }] : [];
	} catch {
		return [];
	}
};

/** What the logs keep that is out of reach. */
export const goneLogs = (repo: Home): readonly Gone[] => {
	const root = join(repo.commonDir, "odin", "run");
	if (!existsSync(root)) return [];
	const paths = pathsOf(repo);
	const known = new Set(paths.map(cycleShardId));
	return [
		...readdirSync(root)
			.filter((name) => !known.has(name))
			.flatMap((name) => strayIn(join(root, name))),
		...paths.flatMap((path) => formerAt(repo, path)),
	];
};

/** The turns in the log of `path` that `to` names, and what of it cannot be read. */
const searched = (repo: Home, path: string, to: QuestionId) => {
	try {
		const log = logAt(repo, path);
		const { turns, lost } = log.read();
		const found = turns
			.filter(isNamed(to))
			.map(({ step }) => ({ path, id: step.id }));
		const problem =
			lost === null ? null : `line ${lost} of ${log.file} is damaged`;
		return { found, problem };
	} catch (error) {
		return { found: [], problem: messageOf(error) };
	}
};

const unknownId = (
	repo: Home,
	to: QuestionId,
	problem: string | null,
): Stopped => {
	const isGone = goneLogs(repo).some(
		({ turn }) => turn !== null && isNamed(to)(turn),
	);
	if (isGone)
		return new Stopped(
			`${to.text} cannot be answered: its worktree is not there now (removed, moved, made again, or on a drive that is away); nothing was sent`,
		);
	return new Stopped(
		problem === null
			? `no question has the id ${to.text}; nothing was sent. odin run --questions lists the open ones`
			: `cannot tell which question ${to.text} is: ${problem}; nothing was sent`,
	);
};

/** The worktree whose session `to` names. */
export const worktreeOf = (repo: Home, to: QuestionId): string => {
	const all = pathsOf(repo).map((path) => searched(repo, path, to));
	const found = all.flatMap((one) => one.found);
	const [first] = found;
	if (first === undefined) {
		const problems = all.flatMap(({ problem }) => problem ?? []);
		throw unknownId(repo, to, problems[0] ?? null);
	}
	if (found.length === 1) return first.path;
	throw new Stopped(
		`${to.text} names ${found.length} sessions; nothing was sent. Give the whole id of one`,
		found.map(({ path, id }) => `${id}.${to.turn}: ${path}`),
	);
};

/** `13:15`, with the day before it when that is not today. */
const clockOf = (at: number, now: number): string => {
	const [then = "", today = ""] = [at, now].map((ms) =>
		new Date(ms).toLocaleString("sv-SE"),
	);
	const isToday = then.slice(0, 10) === today.slice(0, 10);
	return then.slice(isToday ? 11 : 0, 16);
};

/** Where an answer is about to go: the worktree, under its lock, and its log. */
type Target = {
	readonly repo: Home;
	readonly log: RunLog;
	/** Whether `odin next` still gives the step of a turn (run-interrupted.ts). */
	readonly isNext: (turn: Newest) => boolean;
	/** The command that goes on with the run, from where the caller stands. */
	readonly goOn: string;
};

/** Why nothing can go to `to`, which is not the newest turn of the log. */
const overReason = (
	{ repo, log }: Target,
	to: QuestionId,
	now: number,
): Stopped => {
	const { turns } = log.read();
	const at = turns.findIndex(isNamed(to));
	const later = turns[at + 1];
	if (at === -1 || later === undefined)
		return new Stopped(`no question has the id ${to.text}; nothing was sent`);
	const time = clockOf(later.step.since, now);
	if (later.step.id !== turns[at]?.step.id)
		return new Stopped(
			`${to.text} is over: a newer session started at ${time}; nothing was sent`,
		);
	const isOpenEnded = isLeft(later) && later.asked === null;
	return new Stopped(
		isOpenEnded
			? `cannot tell whether the answer given to ${to.text} at ${time} arrived, since no odin run follows its session; run odin run in ${repo.root}; nothing was sent`
			: `${to.text} was answered at ${time}; nothing was sent`,
	);
};

/** Refuses a turn with no end: the caller holds the lock, so no run follows it. */
const refuseUnfollowed = ({ repo }: Target, turn: Newest): void => {
	if (isLeft(turn) && turn.asked === null)
		throw new Stopped(`${unfollowed(turn.step, repo.root)}; nothing was sent`);
};

/** Why nothing can be said to the session of a turn that ended, or null. */
const silentReason = (
	{ isNext, goOn }: Target,
	turn: Newest,
): string | null => {
	if (!turn.isReached)
		return `never reached Claude, so there is no session to go on with; run ${goOn} to start its step anew`;
	if (turn.asked !== null || !turn.isPassed) return null;
	// One that was interrupted may still have its step to do.
	return turn.ended !== "finished" && isNext(turn)
		? null
		: "asked nothing, and the run went on after it";
};

/** The newest turn of the log, which `to` must name. */
const namedTurn = (target: Target, to: QuestionId, now: number): Newest => {
	const newest = target.log.newest();
	if (newest === null || !isNamed(to)(newest))
		throw overReason(target, to, now);
	refuseUnfollowed(target, newest);
	const why = silentReason(target, newest);
	if (why === null) return newest;
	throw new Stopped(`${to.text} ${why}; nothing was sent`);
};

/** What other worktrees may wait for, one line each. */
const othersOf = ({ repo, log }: Target): readonly string[] =>
	fleetOf(repo)
		.filter(({ path }) => basename(log.root) !== cycleShardId(path))
		.flatMap(({ path, state }) => {
			if (state.kind === "unknown") return [`${path}: ${state.why}`];
			if (state.kind !== "open") return [];
			const { step } = state.turn;
			return [`${path}: ${nameOf(step)} has a question, id ${idOf(step)}`];
		});

/** How to speak to the session of a turn that asked nothing, when that can be done. */
const orSpeak = (target: Target, turn: Newest): string =>
	silentReason(target, turn) === null
		? `, or ${answerWith(turn.step)} only to tell that session something new`
		: "";

/** The newest turn of the log, which must hold the one open question. */
const onlyQuestion = (target: Target): Newest => {
	const newest = target.log.newest();
	const others = othersOf(target);
	if (newest === null)
		throw new Stopped(
			`there is no session to answer here: run ${target.goOn} first, or name the question with --answer-to`,
			others,
		);
	refuseUnfollowed(target, newest);
	const { step, asked } = newest;
	if (asked === null)
		throw new Stopped(
			`the last session here (${nameOf(step)}) has no open question, so nothing was sent: run ${target.goOn} to go on${orSpeak(target, newest)}`,
			others,
		);
	if (others.length > 0)
		throw new Stopped(
			`another worktree may wait for an answer too, so nothing was sent; say which question this is for: ${answerWith(step)}`,
			others,
		);
	return newest;
};

/** The turn that an answer goes to: the one `to` names, or with null the one open question
    of the repository. Throws a Stopped when there is none. */
export const checkAnswer = (
	target: Target,
	to: QuestionId | null,
	now: number,
): Newest => (to === null ? onlyQuestion(target) : namedTurn(target, to, now));
