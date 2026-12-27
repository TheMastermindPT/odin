// kept-answer.mjs: a worktree keeps one last human answer. A yes or no that
// `odin run --answer-to` kept (`decision`, src/run-decision.ts) would be gone with the next
// answer to anything, and nothing would tell any more that the contract it was about
// changed since. So the next answer carries the last such decision as `before`, unless it
// is one about the same: approval.mjs reads them all. The cycle hook, src/run-answer.ts and
// src/run-decision.ts write them.
//
// Importable: withKept, chainOf.

const isKept = (answer) =>
	typeof answer?.at === "string" &&
	typeof answer.decision?.id === "string" &&
	Array.isArray(answer.questions);

/** `last` and every answer that it carries, the newest first; none for undefined. */
export const chainOf = (last) => (last ? [last, ...chainOf(last.before)] : []);

/** `last`, with `before`, the kept decision in `old`, the answer it takes the place of, or
    the one that `old` carries itself. Without one, `last` as it is. A kept decision carries
    one other and no more, so the chain ends. */
export const withKept = (last, old) => {
	const kept = chainOf(old).find(isKept);
	if (kept === undefined) return last;
	const { before, ...own } = kept;
	const isEnd = before === undefined || last.decision !== undefined;
	return { ...last, before: isEnd ? own : kept };
};
