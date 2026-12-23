// answer-scope.mjs: whether a human answer that is there may prove what is recorded now.
// approval.mjs finds the answer; this says what it was about, in two cases:
//
// An answer that `odin run --answer-to` kept (`decision`, src/run-decision.ts) says what the
// question was about (src/run-asked.ts):
//   contracts  for an approval: the text of each contract file, by its real path. A later
//              text keeps the answer by the rule that keeps an approval (append-only.mjs);
//   commits    for an acceptance: the commits that HEAD and the build branch stood at.
// It is no answer to another text, or to a commit that came later: the developer has to be
// asked again. One that does not say (kept by an older odin) is taken as such an answer.
//
// An answer as the cycle hook left it, that nothing kept yet. Under the id of a decision of
// `odin run` nothing says yet what it was about, and "Request changes" is a no, whoever
// asked: nothing is recorded on either. An overlap question is about no contract, so it
// proves nothing. Beside a kept answer only a newer no, or a newer answer to the same
// decision, says anything: whatever else was asked since is about something else.
//
// Importable: askedText, outdatedReason, rawProblem, newerProblem.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendOnlyProblems } from "./append-only.mjs";
import { isDecisionId } from "./decision-id.mjs";
import { isStepChoice } from "./interrupted-choice.mjs";
import { isOverlapId } from "./overlap-answers.mjs";
import { realPosix } from "./real-path.mjs";

const CONTRACT_CHANGED = "the contract changed after the answer; ask again";
const COMMIT_CHANGED = "the commit is not one the answer was about; ask again";

const keyOf = (path) =>
	process.platform === "win32" ? path.toLowerCase() : path;

/** The text of `artifact` in `contracts`, or undefined when the answer was not about it. */
export const askedText = (contracts, artifact) => {
	const own = keyOf(realPosix(artifact));
	return Object.entries(contracts).find(([path]) => keyOf(path) === own)?.[1];
};

/** Whether the `text` that was asked about still stands in `artifact` (append-only.mjs,
    which compares files). Throws when git cannot compare them. */
const stillStands = (text, artifact) => {
	const folder = mkdtempSync(join(tmpdir(), "odin-asked-"));
	try {
		const asked = join(folder, "asked.md");
		writeFileSync(asked, text);
		return appendOnlyProblems(asked, artifact).length === 0;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
};

/** Why the kept answer to `decision` is not about what is recorded, or null when it is:
    the approval of `artifact`, or with `kind` "accept" the acceptance of a commit, for
    which `isIn(commits)` says whether one of `commits` holds it. */
export const outdatedReason = (decision, { artifact, kind, isIn }) => {
	if (kind !== "approve")
		return isIn(decision.commits ?? []) ? null : COMMIT_CHANGED;
	const text = askedText(decision.contracts ?? {}, artifact);
	return text !== undefined && stillStands(text, artifact)
		? null
		: CONTRACT_CHANGED;
};

const answeredIn = ({ questions }) =>
	questions.filter(({ answer }) => (answer ?? null) !== null);

const pendingProblem = (id) => ({
	note: `the last human answer in this worktree is to the decision ${id} of odin run, which has not got it yet: give it with odin run --answer-to=${id} --answer="<label>" first, then record it again. When odin run says that no decision has that id now, start odin run and ask what it asks`,
	isRefused: true,
});

const REQUEST_CHANGES = /^(?:\d+\s*[.)]\s*)?request changes$/i;

/** Whether one of the labels picked, joined as the hook joins them, asks for changes. */
const asksForChanges = ({ answer }) =>
	answer.split(", ").some((label) => REQUEST_CHANGES.test(label.trim()));

/** The refusal when one of `answered` that is to no decision of `odin run` is a no, else
    null. */
const noProblem = (answered) =>
	answered.some((one) => !isDecisionId(one.header) && asksForChanges(one))
		? {
				note: "the last human answer in this worktree asks for changes; ask again before anything is recorded",
				isRefused: true,
			}
		: null;

/** Why the answer `last`, which nothing kept, proves nothing: `{ note }`, with
    `isRefused` when nothing may be recorded; null when it may. */
export const rawProblem = (last) => {
	const answered = answeredIn(last);
	// How a step goes on is no yes or no to anything; a question beside it still counts.
	const pending = answered.find(
		({ header, answer }) => isDecisionId(header) && !isStepChoice(answer),
	);
	if (pending !== undefined) return pendingProblem(pending.header);
	if (answered.some(({ header }) => isOverlapId(header)))
		return {
			note: "the last human answer in this worktree was to an overlap question of odin run",
		};
	return noProblem(answered);
};

/** Why nothing may be recorded on the kept answer to the decision `id` once the developer
    gave the answer `newer`, which nothing kept, or null when it says nothing of it. */
export const newerProblem = (newer, id) => {
	const answered = answeredIn(newer);
	return answered.some(({ header }) => header === id)
		? pendingProblem(id)
		: noProblem(answered);
};
