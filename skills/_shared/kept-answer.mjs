// kept-answer.mjs: a worktree keeps one last human answer. A yes or no that
// `odin run --answer-to` kept (`decision`, src/run-decision.ts) would be gone with the next
// answer to anything, and nothing would tell any more that the contract it was about
// changed since. So the next answer carries the last such decision as `before`, unless it
// is one about the same: approval.mjs reads them all. The cycle hook, src/run-answer.ts and
// src/run-decision.ts write them.
// An answer whose question named what it is about (`marks`, bound-question.mjs), and a
// "Request changes", are carried too for as long as they count: the yes to a slice is not
// lost when the next question is whether to commit it, and neither is the no after it.
//
// Importable: ANSWER_WINDOW_MS, withKept, chainOf, chained.

import { isRequestForChanges } from "./answer-scope.mjs";

/** How long a human answer counts. */
export const ANSWER_WINDOW_MS = 15 * 60_000;

const isAnswer = (answer) =>
	typeof answer?.at === "string" &&
	Array.isArray(answer.questions) &&
	answer.questions.every((one) => typeof (one?.answer ?? "") === "string");

const isKept = (answer) =>
	isAnswer(answer) && typeof answer.decision?.id === "string";

const isCarried = (answer, now) =>
	isAnswer(answer) &&
	now - Date.parse(answer.at) <= ANSWER_WINDOW_MS &&
	(Array.isArray(answer.marks) || isRequestForChanges(answer));

/** `last` and every answer that it carries, the newest first; none for undefined. */
export const chainOf = (last) => (last ? [last, ...chainOf(last.before)] : []);

/** The answers of `chain` as chainOf gives them, one behind the other again; undefined for
    none. */
export const chained = (chain) =>
	chain.reduceRight(
		(rest, { before: _, ...own }) =>
			rest === undefined ? own : { ...own, before: rest },
		undefined,
	);

/** `last`, with the answers that it carries as `before`, one behind the other: of `old`, the
    answer it takes the place of, and of those that `old` carries itself. Without one, `last`
    as it is. Of kept decisions a kept decision carries one and any other answer two, and the
    rest only while it counts, so the chain ends. */
export const withKept = (last, old) => {
	const chain = chainOf(old);
	const most = last.decision === undefined ? 2 : 1;
	const kept = chain.filter(isKept).slice(0, most);
	const now = Date.parse(last.at);
	const before = chained(
		chain.filter(
			(one) => kept.includes(one) || (!isKept(one) && isCarried(one, now)),
		),
	);
	return before === undefined ? last : { ...last, before };
};
