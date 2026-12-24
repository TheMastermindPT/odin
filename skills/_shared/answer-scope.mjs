// answer-scope.mjs: what one human answer says of what is recorded now. approval.mjs gathers
// the answers and judges which one counts; this reads a single one, of two kinds:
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
// asked: nothing is recorded on either. A session's own "Approve" or "Accept" is a yes
// (isYes), which lifts what was answered before it, but no kept no to just this
// (isNoToThis). An overlap question is about no contract, and the choice how a step goes on
// is about nothing at all, so they prove nothing.
//
// Importable: askedText, keptNote, rawNote, isRequestForChanges, isNoToThis, isYes,
// otherNote.

import { readFileSync } from "node:fs";
import { stillStands } from "./append-only.mjs";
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

const answeredIn = ({ questions }) =>
	questions.filter(({ answer }) => (answer ?? null) !== null);

/** The labels that say something of an approval or an acceptance, without their number and
    "(Recommended)". The skills offer these (briefs-and-approvals.md); any other label, such
    as "Accept without proof" or "Yes", is no such word. */
const LABELS = {
	changes: /^request changes$/i,
	approve:
		/^approve(?: (?:the )?(?:contract|slice|intent|design|brief|behaviors))?(?: (?:and build|without (?:the )?build))?$/i,
	accept: /^accept(?: (?:the |this )?(?:slice|revision|result))?$/i,
};

/** Whether one of the labels picked, joined as the hook joins them, is `name`. */
const isPicked = (last, name) =>
	answeredIn(last)
		.flatMap(({ answer }) => answer.split(", "))
		.map((label) => label.trim().replace(/^\d+\s*[.)]\s*/, ""))
		.map((label) => label.replace(/ \(recommended\)$/i, ""))
		.some((label) => LABELS[name].test(label));

export const isRequestForChanges = (last) => isPicked(last, "changes");

/** Whether `last` says yes to an approval or to an acceptance (`kind`). */
export const isYes = (last, kind) => isPicked(last, kind);

/** The way on to a decision that is asked again. A session that `odin run` started cannot
    start it. */
const askAgain = () =>
	process.env.ODIN_RUN === "1"
		? "end this step and say why, so that odin run asks the developer again"
		: "start odin run and ask what it asks";

/** Why nothing may be recorded on the kept answer `last`, or null when it is the yes to
    just this: the approval of `artifact`, or with `kind` "accept" the acceptance of a
    commit, for which `isIn(commits)` says whether one of `commits` holds it. */
export const keptNote = ({ decision, questions }, { artifact, kind, isIn }) => {
	if (decision.grants !== kind)
		return `the developer answered "${questions[0]?.answer}" to the decision ${decision.id} of odin run, which is no yes to this: ${askAgain()}`;
	if (kind !== "approve")
		return isIn(decision.commits ?? []) ? null : COMMIT_CHANGED;
	const text = askedText(decision.contracts ?? {}, artifact);
	return text !== undefined && stillStands(text, artifact)
		? null
		: CONTRACT_CHANGED;
};

const bodyOf = (text) =>
	text.replaceAll("\r\n", "\n").replace(/^---\n[\s\S]*?\n---\n/, "");

/** Whether the kept answer `last` asks for changes and nothing changed since: the contract
    `artifact` reads the same, or the commit is one it was about. A session's own "Approve"
    names no contract, so then it may be to another slice, and does not lift this no. A no
    that does not say what it was about (kept by an older odin) is taken as such a one. */
export const isNoToThis = (last, { artifact, kind, isIn }) => {
	if (!isRequestForChanges(last)) return false;
	const { commits, contracts = {} } = last.decision;
	if (kind !== "approve") return commits === undefined || isIn(commits);
	const text = askedText(contracts, artifact);
	return (
		text === undefined ||
		bodyOf(text) === bodyOf(readFileSync(artifact, "utf-8"))
	);
};

/** Why nothing may be recorded on the answer `last`, which nothing kept: it is to a
    decision of `odin run`, or a no. Null when it is neither. */
export const rawNote = (last) => {
	// How a step goes on is no yes or no to anything; a question beside it still counts.
	const pending = answeredIn(last).find(
		({ header, answer }) => isDecisionId(header) && !isStepChoice(answer),
	);
	if (pending !== undefined) {
		const id = pending.header;
		const start = `the last human answer in ${last.worktree} is to the decision ${id} of odin run, which has not got it yet`;
		return process.env.ODIN_RUN === "1"
			? `${start}: ${askAgain()}`
			: `${start}: give it with odin run --answer-to=${id} --answer="<label>" first, then record it again. When odin run says that no decision has that id now, ${askAgain()}`;
	}
	return isRequestForChanges(last)
		? `the last human answer in ${last.worktree} asks for changes; ask again before anything is recorded`
		: null;
};

/** Why the worktree's own answer `last` proves nothing although it is neither a no nor to
    what is recorded, or null when it counts: the answer to a session's own question. */
export const otherNote = (last) => {
	const answered = answeredIn(last);
	const start = "the last human answer in this worktree";
	if (
		answered.length > 0 &&
		answered.every(({ answer }) => isStepChoice(answer))
	)
		return `${start} only says how a step of odin run goes on`;
	if (last.decision !== undefined) return `${start} was to another decision`;
	return answered.some(({ header }) => isOverlapId(header))
		? `${start} was to an overlap question of odin run`
		: null;
};
