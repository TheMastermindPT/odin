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
// An answer as the cycle hook left it, that nothing kept yet. It says something of this only
// when its question named just this (bound-question.mjs): Odin's own question by its id, where
// the place of the option decides, or a session's own by the names in it, where the label has
// to be Odin's word ("Approve", "Accept" or "Request changes"). A yes to anything else, the
// permission to build a later slice among it, proves nothing. Under the id of a decision of
// `odin run` nothing says yet what it was about, and "Request changes" to a question that
// names nothing may be about this: nothing is recorded on either.
//
// Importable: askedText, keptNote, rawNote, noNote, saidOf, isRequestForChanges.

import { stillStands } from "./append-only.mjs";
import { isNamedIn, isQuestionId } from "./bound-question.mjs";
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

/** The questions of an answer that were answered, each with its mark (bound-question.mjs). */
const answeredIn = ({ questions, marks = [] }) =>
	questions
		.map((question, i) => ({ ...question, mark: marks[i] ?? null }))
		.filter(({ answer }) => (answer ?? null) !== null);

/** The labels that say something of an approval or an acceptance, without their number and
    "(Recommended)". The skills offer these (briefs-and-approvals.md); any other label, such
    as "Accept without proof" or "Yes", is no such word. */
const LABELS = {
	changes: /^request changes$/i,
	approve:
		/^approve(?: (?:the )?(?:contract|slice|intent|design|brief|behaviors))?(?: (?:and build|without (?:the )?build))?$/i,
	accept: /^accept(?: (?:the |this )?(?:slice|revision|result))?$/i,
};

/** Whether one of the labels in `answer`, joined as the hook joins them, is `name`. */
const isPicked = ({ answer }, name) =>
	answer
		.split(", ")
		.map((label) => label.trim().replace(/^\d+\s*[.)]\s*/, ""))
		.map((label) => label.replace(/ \(recommended\)$/i, ""))
		.some((label) => LABELS[name].test(label));

export const isRequestForChanges = (last) =>
	answeredIn(last).some((one) => isPicked(one, "changes"));

/** What the answer to one of Odin's own questions says, `asked` being that question as it is
    asked now: a yes only by the place of its option among as many as Odin wrote. The hook of
    an older odin kept no place: then the number of the label is it. */
const saidByPlace = ({ answer, mark }, { yes }) => {
	const place = mark === null ? Number.parseInt(answer, 10) : mark.option;
	const isAsWritten = mark === null || mark.of === yes + 1;
	return isAsWritten && place >= 1 && place <= yes ? "yes" : "no";
};

/** What the answer to a question of a session's own says. */
const saidInWords = (one, { artifact, kind, commit }) => {
	const named = kind === "approve" ? undefined : (commit ?? "");
	if (!isNamedIn(one.mark, artifact, named)) return null;
	if (isPicked(one, "changes")) return "no";
	return isPicked(one, kind) ? "yes" : null;
};

/** What the answer `last`, which nothing kept, says of just this: the approval or acceptance
    (`kind`) of `artifact`, for an acceptance at `commit`, which `bound` asks for (the
    questions as Odin writes them now). "yes", "no", or null for nothing. A no beats a yes of
    the same panel. */
export const saidOf = (last, about) => {
	const said = answeredIn(last).map((one) => {
		if (!isQuestionId(one.header)) return saidInWords(one, about);
		const asked = about.bound.find(({ id }) => id === one.header);
		return asked === undefined ? null : saidByPlace(one, asked);
	});
	return ["no", "yes"].find((word) => said.includes(word)) ?? null;
};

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

const namesNothing = ({ header, mark }) =>
	!isQuestionId(header) && mark === null;

/** Why nothing may be recorded on the answer `last`, which nothing kept: it is to a
    decision of `odin run`, or a no whose question names nothing, so it may be to this. Null
    when it is neither. */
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
	const isNo = answeredIn(last).some(
		(one) => namesNothing(one) && isPicked(one, "changes"),
	);
	return isNo ? noNote(last) : null;
};

/** Why nothing may be recorded on the no `last`. */
export const noNote = ({ worktree }) =>
	`the last human answer in ${worktree} asks for changes; ask again before anything is recorded`;
