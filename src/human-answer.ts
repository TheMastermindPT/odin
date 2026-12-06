// human-answer.ts: the one owner of "is there a fresh human answer here?", the rule
// `odin decide --owner human` and `odin cross run --driver` (with cross-model review off)
// both use. The answer is `<git-dir>/odin/last-answer.json` (written by the cycle hook)
// of the worktree the call is made from (approvalPlaceOf), at most ANSWER_WINDOW_MS old
// (CLOCK_AHEAD_MS ahead allowed), with at least one question answered.
//
// Three outcomes, never two (degrade-distinguishes-broken): a usable answer, none to
// use (no file, stale, another worktree, all answers null), or a file that cannot be
// read (`problem`). Each caller decides what a problem means for it.

import {
	ANSWER_WINDOW_MS,
	approvalPlaceOf,
	isFreshHere,
	type LastAnswer,
	readLastAnswer,
} from "../skills/_shared/approval.mjs";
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
	const place = answerPlace(artifact, cwd);
	const read = readLastAnswer(`${place.gitDir}/odin/last-answer.json`);
	if (read.problem !== undefined)
		return { kind: "problem", problem: read.problem };
	const last = read.last;
	if (last === undefined || !isUsable(last, place.worktree, now))
		return { kind: "none", reason: NO_ANSWER_REASON };
	return { kind: "usable", last };
};
