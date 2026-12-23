// answer-scope.mjs: whether a human answer that is there may prove what is recorded now.
// approval.mjs finds the answer; this says what it was about, in two cases:
//
// An answer that `odin run --answer-to` kept (`decision`, src/run-decision.ts) says what the
// question was about (src/run-asked.ts):
//   contracts  for an approval: the hash of each contract file of the feature
//              (approval-match.mjs askedHashOf), by its real path;
//   commits    for an acceptance: the commits that HEAD and the build branches stood at.
// It is no answer to a text, or to a commit, that came later: the developer has to be asked
// again. One that does not say (kept by an older odin) is taken as such an answer.
//
// An answer as the cycle hook left it, that nothing kept yet. Under the id of a decision of
// `odin run` nothing says yet what it was about, so what is recorded waits until it is
// given to `odin run`. An overlap question is about no contract, and "Request changes" is a
// no, whoever asked: neither proves anything.
//
// Importable: outdatedReason, rawProblem.

import { readFileSync } from "node:fs";
import { askedHashOf } from "./approval-match.mjs";
import { isDecisionId } from "./decision-id.mjs";
import { isStepChoice } from "./interrupted-choice.mjs";
import { isOverlapId } from "./overlap-answers.mjs";
import { realPosix } from "./real-path.mjs";

const CONTRACT_CHANGED = "the contract changed after the answer; ask again";
const COMMIT_CHANGED = "the commit is not one the answer was about; ask again";

const keyOf = (path) =>
	process.platform === "win32" ? path.toLowerCase() : path;

/** Whether `contracts` holds the text that `artifact` has now. */
const isSameText = (contracts, artifact) => {
	const own = keyOf(realPosix(artifact));
	const asked = Object.entries(contracts).find(([path]) => keyOf(path) === own);
	return asked?.[1] === askedHashOf(readFileSync(artifact, "utf-8"));
};

/** Why the kept answer to `decision` is not about what is recorded, or null when it is:
    the approval of `artifact`, or with `kind` "accept" the acceptance of a commit, for
    which `isIn(commits)` says whether one of `commits` holds it. */
export const outdatedReason = (decision, { artifact, kind, isIn }) => {
	if (kind === "approve")
		return isSameText(decision.contracts ?? {}, artifact)
			? null
			: CONTRACT_CHANGED;
	return isIn(decision.commits ?? []) ? null : COMMIT_CHANGED;
};

const REQUEST_CHANGES = /^(?:\d+\s*[.)]\s*)?request changes$/i;

/** Whether one of the labels picked, joined as the hook joins them, asks for changes. */
const asksForChanges = ({ answer }) =>
	answer.split(", ").some((label) => REQUEST_CHANGES.test(label.trim()));

/** Why the answer `questions`, which nothing kept, proves nothing: `{ note }`, with
    `isRefused` when the record has to wait for it; null when it may. */
export const rawProblem = ({ questions }) => {
	const answered = questions.filter(({ answer }) => (answer ?? null) !== null);
	// How a step goes on is no yes or no to anything; a question beside it still counts.
	const pending = answered.find(
		({ header, answer }) => isDecisionId(header) && !isStepChoice(answer),
	);
	if (pending !== undefined)
		return {
			note: `the last human answer in this worktree is to the decision ${pending.header} of odin run, which has not got it yet: give it with odin run --answer-to=${pending.header} --answer="<label>" first, then record it again`,
			isRefused: true,
		};
	if (answered.some(({ header }) => isOverlapId(header)))
		return {
			note: "the last human answer in this worktree was to an overlap question of odin run",
		};
	return answered.some(asksForChanges)
		? { note: "the last human answer in this worktree asks for changes" }
		: null;
};
