// human-answer.ts: the one owner of "is there a fresh human answer here?", the rule
// `odin decide --owner human` and `odin cross run --driver` (with cross-model review off)
// both use. The answer is `<git-dir>/odin/last-answer.json` (written by the cycle hook)
// of the worktree the call is made from (approvalPlaceOf), at most ANSWER_WINDOW_MS old
// (CLOCK_AHEAD_MS ahead allowed), with at least one question answered. For its own waiver
// question alone, `odin accept --unproven` also reads the main checkout's (mainAnswerAt),
// and looks when `odin run` last kept one in another linked worktree (movedAnswersAt).
//
// Three outcomes, never two (degrade-distinguishes-broken): a usable answer, none to
// use (no file, stale, another worktree, all answers null), or a file that cannot be
// read (`problem`). Each caller decides what a problem means for it.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
	ANSWER_WINDOW_MS,
	approvalPlaceOf,
	isFreshHere,
	type LastAnswer,
	readLastAnswer,
} from "../skills/_shared/approval.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import type { AbsPath } from "./packet-types.ts";

export const NO_ANSWER_REASON = `no human answer in the last ${ANSWER_WINDOW_MS / 60_000} min in this worktree`;

export type HumanAnswer =
	| { readonly kind: "usable"; readonly last: LastAnswer }
	| { readonly kind: "none"; readonly reason: string }
	| { readonly kind: "problem"; readonly problem: string };

/** True when `last` is from `worktree`, fresh at `now`, with a question answered. */
const isUsable = (last: LastAnswer, worktree: string, now: number) =>
	isFreshHere(last, worktree, { now, windowMs: ANSWER_WINDOW_MS }) &&
	last.questions.some((q) => q.answer !== null);

/** The git dir and worktree `cwd` records `artifact` from (approvalPlaceOf); throws
    when git cannot say. */
const answerPlace = (artifact: AbsPath, cwd: AbsPath) => {
	const place = approvalPlaceOf(artifact, cwd);
	if (place.problem !== undefined) throw new Error(place.problem);
	if (place.outside) throw new Error("not a git repository");
	return place;
};

/** The human answer of the worktree `cwd` records `artifact` from, at `now` (ms).
    Throws when git cannot say where that is. */
export const humanAnswerAt = (
	artifact: AbsPath,
	cwd: AbsPath,
	now: number,
): HumanAnswer => {
	const { gitDir, worktree } = answerPlace(artifact, cwd);
	return answerIn(gitDir, worktree, now);
};

/** The human answer kept in `gitDir` for its `worktree`. */
const answerIn = (
	gitDir: string,
	worktree: string,
	now: number,
): HumanAnswer => {
	const { last, problem } = readLastAnswer(`${gitDir}/odin/last-answer.json`);
	if (problem !== undefined) return { kind: "problem", problem };
	if (last === undefined || !isUsable(last, worktree, now))
		return { kind: "none", reason: NO_ANSWER_REASON };
	return { kind: "usable", last };
};

/** The human answer of the repository's main checkout, where one window may drive several
    worktrees, for a call that humanAnswerAt judges in a linked one; none when that is the
    main checkout itself or there is no main checkout. It may be about anything: the caller
    counts it only for the very question it asked. */
export const mainAnswerAt = (
	artifact: AbsPath,
	cwd: AbsPath,
	now: number,
): HumanAnswer => {
	const { gitDir, commonDir, worktree } = answerPlace(artifact, cwd);
	const isMain = realPosix(gitDir) === commonDir;
	// Git lists the main checkout first. No answer names a bare repository as its worktree.
	const main = isMain ? undefined : listWorktrees(worktree)[0];
	return main === undefined
		? { kind: "none", reason: NO_ANSWER_REASON }
		: answerIn(commonDir, main.path, now);
};

/** The answer in `file` when `odin run` kept it, not the hook of a window there. */
const keptByRun = (file: string): readonly LastAnswer[] => {
	const { last, problem } = readLastAnswer(file);
	if (problem !== undefined) throw new Error(problem);
	if (last === undefined) return [];
	const isHooks = last.decision === undefined && last.question_at === undefined;
	return isHooks ? [] : [last];
};

/** The answers that `odin run --answer-to` kept in the other linked worktrees than that
    of humanAnswerAt, to a decision or to a session's question. The window that got one
    keeps it no more (run-answer.ts), so its own last answer does not show that a newer one
    was given there. Throws when one cannot be read. */
export const movedAnswersAt = (
	artifact: AbsPath,
	cwd: AbsPath,
): readonly LastAnswer[] => {
	const { gitDir, commonDir } = answerPlace(artifact, cwd);
	const folder = join(commonDir, "worktrees");
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.map((name) => join(folder, name))
		.filter((dir) => realPosix(dir) !== realPosix(gitDir))
		.flatMap((dir) => keptByRun(join(dir, "odin", "last-answer.json")));
};
