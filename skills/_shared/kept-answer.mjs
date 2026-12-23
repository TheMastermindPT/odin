// kept-answer.mjs: a worktree keeps one last human answer. A yes or no that
// `odin run --answer-to` kept (`decision`, src/run-decision.ts) would be gone with the next
// answer to anything, and nothing would tell any more that the contract it was about
// changed since. So an answer that is no such decision carries the last one that was, as
// `before`: approval.mjs reads both. The cycle hook and src/run-answer.ts write them.
//
// Importable: withKept.

const isKept = (answer) =>
	typeof answer?.at === "string" &&
	typeof answer.decision?.id === "string" &&
	Array.isArray(answer.questions);

/** `last`, with `before`, the kept decision in `old`, the answer it takes the place of, or
    the one that `old` carries itself. Without one, `last` as it is. */
export const withKept = (last, old) => {
	const kept = [old, old?.before].find(isKept);
	if (kept === undefined) return last;
	const { before: _, ...own } = kept;
	return { ...last, before: own };
};
