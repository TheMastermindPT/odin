// run-fleet.ts: what the run logs (run-log.ts) of all worktrees of a repository say, and
// which session an answer may go to. Nothing is stored here: the logs are the only record.
// A worktree is one of
//   open      its newest turn asked, and nothing started since;
//   working   its newest turn has no end yet, and an `odin run` follows it;
//   unknown   its log cannot be read, or nobody follows that turn, so it may have asked;
//   idle      no session, or one that ended without a question.
// An answer goes to the turn its id names (`--answer-to`), or, with no id, to the one open
// question. Anything else is a Stopped, before anything is sent: an answered question, an
// unknown id, or one that cannot be told. run.ts calls checkAnswer under the lock of the
// worktree, so of two callers with one question only the first is let through.
//
// Importable: fleetOf, goneLogs, worktreeOf, checkAnswer, questionId, QuestionId, Place,
// Gone.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { isLockHeld } from "./preserve-lock.ts";
import {
	LOG_NAME,
	type Log,
	type Newest,
	RunLog,
	readLog,
	type Step,
} from "./run-log.ts";
import { answerWith, idOf } from "./run-show.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

type Home = Pick<Repo, "commonDir" | "root">;

type State =
	| { readonly kind: "open"; readonly turn: Newest; readonly asked: string }
	| { readonly kind: "working"; readonly turn: Newest }
	| { readonly kind: "unknown"; readonly why: string }
	| { readonly kind: "idle" };

/** A worktree and its log. */
export type Place = {
	readonly path: string;
	readonly log: RunLog;
	readonly state: State;
};

/** A log whose worktree was removed or moved, with the turn it left without an end. */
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

const stateOf = (path: string, log: RunLog): State => {
	const isFollowed = (): boolean => isLockHeld(log, new Date());
	// Looked at before and after the log is read: a run may start or end in between.
	const wasFollowed = isFollowed();
	let turn: Newest | null;
	try {
		turn = log.newest();
	} catch (error) {
		return { kind: "unknown", why: messageOf(error) };
	}
	if (turn === null || turn.ended !== null) return { kind: "idle" };
	if (turn.asked !== null) return { kind: "open", turn, asked: turn.asked };
	if (wasFollowed || isFollowed()) return { kind: "working", turn };
	return {
		kind: "unknown",
		why: `cannot tell whether ${nameOf(turn.step)} has asked something, since no odin run follows its session; run odin run in ${path}`,
	};
};

/** The worktrees of the repository that are there. */
const logsOf = ({ root, commonDir }: Home) =>
	listWorktrees(root)
		.filter(({ bare, prunable }) => !bare && !prunable)
		.map(({ path }) => ({ path, log: new RunLog({ commonDir, root: path }) }));

/** Every worktree of the repository, with what its log says now. */
export const fleetOf = (repo: Home): readonly Place[] =>
	logsOf(repo).map(({ path, log }) => ({
		path,
		log,
		state: stateOf(path, log),
	}));

/** The logs of worktrees that are no longer there, when they left something open. */
export const goneLogs = (repo: Home): readonly Gone[] => {
	const root = join(repo.commonDir, "odin", "run");
	if (!existsSync(root)) return [];
	const known = new Set(logsOf(repo).map(({ log }) => log.root));
	return readdirSync(root)
		.map((name) => join(root, name))
		.filter((folder) => !known.has(folder))
		.flatMap((folder): readonly Gone[] => {
			try {
				const { turns, damaged } = readLog(join(folder, LOG_NAME));
				if (damaged !== null) return [{ folder, turn: null }];
				const turn = turns.at(-1);
				return turn === undefined || turn.ended !== null
					? []
					: [{ folder, turn }];
			} catch {
				return [{ folder, turn: null }];
			}
		});
};

/** Why a part of the log `file` cannot be read, or null. */
const lostIn = (file: string, { lost }: Log): string | null =>
	lost === null ? null : `line ${lost} of ${file} is damaged`;

/** The turns of `log` that `to` names, and what of it cannot be read. */
const searched = (log: RunLog, to: QuestionId) => {
	try {
		const read = readLog(log.file);
		const ids = read.turns.filter(isNamed(to)).map(({ step }) => step.id);
		return { ids, problem: lostIn(log.file, read) };
	} catch (error) {
		return { ids: [], problem: messageOf(error) };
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
			`${to.text} cannot be answered: its worktree was removed or moved; nothing was sent`,
		);
	return new Stopped(
		problem === null
			? `no question has the id ${to.text}; nothing was sent. odin run --questions lists the open ones`
			: `cannot tell which question ${to.text} is: ${problem}; nothing was sent`,
	);
};

/** The worktree whose session `to` names. */
export const worktreeOf = (repo: Home, to: QuestionId): string => {
	const all = logsOf(repo).map(({ path, log }) => ({
		path,
		...searched(log, to),
	}));
	const found = all.flatMap(({ path, ids }) => ids.map((id) => ({ path, id })));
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

/** Why nothing can go to `to`, which is not the newest turn of `log`. */
const overReason = (log: RunLog, to: QuestionId, now: number): Stopped => {
	const { turns } = readLog(log.file);
	const at = turns.findIndex(isNamed(to));
	const later = turns[at + 1];
	if (at === -1 || later === undefined)
		return new Stopped(`no question has the id ${to.text}; nothing was sent`);
	const time = clockOf(later.step.since, now);
	return new Stopped(
		later.step.id === turns[at]?.step.id
			? `${to.text} was answered at ${time}; nothing was sent`
			: `${to.text} is over: a newer session started at ${time}; nothing was sent`,
	);
};

const refuseWorking = ({ ended, asked }: Newest): void => {
	if (ended === null && asked === null)
		throw new Stopped(
			"the session still works and has asked nothing: run odin run to follow it",
		);
};

/** The newest turn of `log`, which `to` must name. */
const namedTurn = (log: RunLog, to: QuestionId, now: number): Newest => {
	const newest = log.newest();
	if (newest === null || !isNamed(to)(newest)) throw overReason(log, to, now);
	refuseWorking(newest);
	if (newest.asked === null && newest.isPassed)
		throw new Stopped(
			`${to.text} asked nothing, and the run went on after it; nothing was sent`,
		);
	return newest;
};

/** What other worktrees may wait for, one line each. */
const othersOf = (repo: Home, log: RunLog): readonly string[] =>
	fleetOf(repo)
		.filter((place) => place.log.root !== log.root)
		.flatMap(({ path, state }) => {
			if (state.kind === "unknown") return [`${path}: ${state.why}`];
			if (state.kind !== "open") return [];
			const { step } = state.turn;
			return [`${path}: ${nameOf(step)} has a question, id ${idOf(step)}`];
		});

/** The newest turn of `log`, which must hold the one open question. */
const onlyQuestion = (repo: Home, log: RunLog): Newest => {
	const newest = log.newest();
	const others = othersOf(repo, log);
	if (newest === null)
		throw new Stopped(
			"there is no session to answer here: run odin run first, or name the question with --answer-to",
			others,
		);
	refuseWorking(newest);
	const { step, asked } = newest;
	if (asked === null)
		throw new Stopped(
			`the last session here (${nameOf(step)}) has no open question, so nothing was sent: run odin run to go on${newest.isPassed ? "" : `, or ${answerWith(step)} only to tell that session something new`}`,
			others,
		);
	if (others.length > 0)
		throw new Stopped(
			`another worktree may wait for an answer too, so nothing was sent; say which question this is for: ${answerWith(step)}`,
			others,
		);
	return newest;
};

/** The turn of `log` that an answer goes to: the one `to` names, or with null the one open
    question of the repository. Throws a Stopped when there is none. */
export const checkAnswer = (
	{ repo, log }: { readonly repo: Home; readonly log: RunLog },
	to: QuestionId | null,
	now: number,
): Newest => (to === null ? onlyQuestion(repo, log) : namedTurn(log, to, now));
