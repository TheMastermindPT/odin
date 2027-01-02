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
// asked: nothing is recorded on either (rawNote).
//
// An answer to a question that Odin wrote itself (said-answers.mjs), or a "Request changes"
// to any other: saidOf. Only a yes to Odin's question that covered just this proves it. No
// yes to a session's own question does, whatever its words.
//
// Importable: askedText, keptNote, rawNote, saidOf, isRequestForChanges, isChangesLabel.

import { stillStands } from "./append-only.mjs";
import { isQuestionId, nameOf } from "./bound-question.mjs";
import { isDecisionId } from "./decision-id.mjs";
import { isStepChoice } from "./interrupted-choice.mjs";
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

/** Whether `label` is "Request changes", with its number and "(Recommended)" or without. */
export const isChangesLabel = (label) =>
	/^\s*(?:\d+\s*[.)]\s*)?request changes(?: \(recommended\))?\s*$/i.test(label);

/** Whether one of the labels picked, joined as the hook joins them, is "Request changes". */
export const isRequestForChanges = (last) =>
	answeredIn(last).some(({ answer }) =>
		answer.split(", ").some((label) => isChangesLabel(label)),
	);

/** The way on to a decision that is asked again. A session that `odin run` started cannot
    start it. */
const askAgain = () =>
	process.env.ODIN_RUN === "1"
		? "end this step and say why, so that odin run asks the developer again"
		: "start odin run and ask what it asks";

/** That the newest answer in `worktree` is to the decision `id` of `odin run`, which has not
    got it, and the way on. */
const pendingNote = (id, worktree) => {
	const start = `the last human answer in ${worktree} is to the decision ${id} of odin run, which has not got it yet`;
	return process.env.ODIN_RUN === "1"
		? `${start}: ${askAgain()}`
		: `${start}: give it with odin run --answer-to=${id} --answer="<label>" first, then record it again. When odin run says that no decision has that id now, ${askAgain()}`;
};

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

/** Whether the question item `item` covered just what is to be recorded: the text of
    `artifact` as an approval keeps it, or the acceptance that `slice` asks for now, with the
    gap of one without some proofs (`kind` "waive"). */
const isCovered = (item, { artifact, kind, slice }) => {
	if (kind === "approve") return stillStands(item.text, artifact);
	const { hash, commit, gap, notes = [] } = slice ?? {};
	return (
		item.hash === hash &&
		item.commit === commit &&
		item.gap === gap &&
		JSON.stringify(item.notes) === JSON.stringify(notes)
	);
};

const NO_TO_THIS =
	"asks for changes; make them and ask again before anything is recorded";
const NO_TO_GAP =
	"does not accept it without that proof; make the proof and ask again before anything is recorded";
const NO_TO_SOMETHING =
	"asks for changes and does not say of which file: when it was not about this one, ask the question given here";
const NOT_PICKED =
	"was no option of the question as Odin printed it: tell them that an option has to be picked, and ask the question given here as it is printed, with the number of each option";
const NOT_KNOWN =
	"is to a question of Odin's whose file is gone or damaged, so nothing says what it was about: ask the question given here";

/** The note for `answer` when nothing says what it was about. */
const openNote = ({ at, worktree, header }) => {
	if (isDecisionId(header)) return pendingNote(header, worktree);
	const why = isQuestionId(header) ? NOT_KNOWN : NO_TO_SOMETHING;
	return `the answer of ${at} in ${worktree} ${why}`;
};

/** What `answer` (said-answers.mjs) says of what is to be recorded (`about`): `{ isYes }`,
    `{ note, isAsked }` with why nothing may be recorded and whether the question is asked
    (again), or null for nothing. A no to any question about the file ends the yeses before
    it. A yes to another text, commit or note says nothing. */
export const saidOf = (answer, about) => {
	const start = `the answer of ${answer.at} in ${answer.worktree}`;
	if (answer.items === null) return { note: openNote(answer), isAsked: true };
	const own = nameOf(about.artifact);
	const item = answer.items.find(({ name }) => name === own);
	if (item === undefined) return null;
	const isKind = answer.kind === about.kind;
	if (answer.said === "no") {
		const isAsked = !isKind || !isCovered(item, about);
		const no = answer.kind === "waive" ? NO_TO_GAP : NO_TO_THIS;
		return { note: `${start} ${no}`, isAsked };
	}
	if (!isKind) return null;
	if (answer.said === "typed")
		return { note: `${start} ${NOT_PICKED}`, isAsked: true };
	return isCovered(item, about) ? { isYes: true } : null;
};

/** Why nothing may be recorded on the answer `last`, which nothing kept: it is to a
    decision of `odin run`, or a no. Null when it is neither. */
export const rawNote = (last) => {
	// How a step goes on is no yes or no to anything; a question beside it still counts.
	const pending = answeredIn(last).find(
		({ header, answer }) => isDecisionId(header) && !isStepChoice(answer),
	);
	if (pending !== undefined) return pendingNote(pending.header, last.worktree);
	// What was said to Odin's own question, saidOf knows, and of which file.
	const others = last.questions.filter(({ header }) => !isQuestionId(header));
	return isRequestForChanges({ questions: others })
		? `the last human answer in ${last.worktree} asks for changes; ask again before anything is recorded`
		: null;
};
