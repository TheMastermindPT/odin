// bound-question.mjs: the question that asks for one approval or one acceptance, and how an
// answer is tied to it. An answer counts only for what its question named (answer-scope.mjs).
//
// Odin's own question has an id as its header, `<8 hex>.q`, made of what a yes would cover:
// the kind, the file, its contract, the commit and the notes the developer must see. When one
// of them changes it is another question. The hook that keeps an answer adds which option was
// picked, by its place, and how many there were, so the words may be in any language.
//
// A question that a session wrote itself has no id. It is about a file when its text names it
// as `<feature>/<file name>` (`alpha/01-s1`, `alpha/intent`; a path that ends so counts too),
// and for an acceptance also the commit, 7 characters or more of its id. One question may name
// several. Its label then has to be Odin's word (isWord), and any other answer to a question
// that offered such a yes is a no.
//
// These marks are kept beside the answer (`marks`, one for each question, null for one that
// names nothing): hashes of the names, commit ids, the kind of yes that was offered, and
// numbers, never the text.
//
// Importable: isQuestionId, isWord, marksOf, isNamedIn, approveQuestions, acceptQuestion,
// CHOICES.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { contractText } from "./append-only.mjs";
import { numbered } from "./interrupted-choice.mjs";

const QUESTION_ID = /^[0-9a-f]{8}\.q$/;

/** Whether `text` is the id of a question that Odin wrote for one approval or acceptance. */
export const isQuestionId = (text) =>
	typeof text === "string" && QUESTION_ID.test(text);

const hashOf = (text) => createHash("sha256").update(text).digest("hex");

// ---- what a question names ----

/** `alpha/01-s1` for a slice file of the feature alpha, `designs/brief` for a flat one. */
const nameOf = (path) =>
	path
		.replaceAll("\\", "/")
		.replace(/^.*\.odin\/artifacts\//, "")
		.replace(/^features\//, "")
		.replace("/slices/", "/")
		.replace(/\.md$/, "");

const nameHash = (path) => hashOf(nameOf(path).toLowerCase());

const WORD = /[^\s"'`“”‘’«»()<>[\]{},;:?!*|]+/gu;

const namesIn = (text) =>
	(text.match(WORD) ?? [])
		.filter((word) => /[\\/]/.test(word))
		.map((word) => nameHash(word.replace(/\.+$/, "")));

const commitsIn = (text) =>
	text.toLowerCase().match(/\b[0-9a-f]{7,64}\b/g) ?? [];

/** The place of the label `answer` among `labels`, from 1; null when it is none of them, or
    says another number than its place. */
const placeOf = (labels, answer) => {
	const at = labels.indexOf(answer) + 1;
	const said = /^\s*(\d+)\s*[.)]/.exec(String(answer))?.[1];
	return at === 0 || (said !== undefined && Number(said) !== at) ? null : at;
};

/** The labels that say something of an approval or an acceptance, without their number and
    "(Recommended)". The skills offer these (briefs-and-approvals.md); any other label, such
    as "Accept without proof" or "Yes", is no such word. */
const WORDS = {
	changes: /^request changes$/i,
	approve:
		/^approve(?: (?:the )?(?:contract|slice|intent|design|brief|behaviors))?(?: (?:and build|without (?:the )?build))?$/i,
	accept: /^accept(?: (?:the |this )?(?:slice|revision|result))?$/i,
};

/** Whether one of the labels in `answer`, joined as the hook joins them, is the word `name`. */
export const isWord = (answer, name) =>
	String(answer)
		.split(", ")
		.map((label) => label.trim().replace(/^\d+\s*[.)]\s*/, ""))
		.map((label) => label.replace(/ \(recommended\)$/i, ""))
		.some((label) => WORDS[name].test(label));

const markOf = (asked, answer) => {
	const { header, question, options } = Object(asked);
	const labels = (Array.isArray(options) ? options : []).map(
		(option) => option?.label,
	);
	if (isQuestionId(header))
		return { option: placeOf(labels, answer), of: labels.length };
	const text = typeof question === "string" ? question : "";
	const names = namesIn(text);
	if (names.length === 0) return null;
	const asks = ["approve", "accept"].filter((kind) =>
		labels.some((label) => isWord(label, kind)),
	);
	return { names, commits: commitsIn(text), asks };
};

/** `{ marks }` of a panel's `questions`, as they were asked, with the `answers` as they are
    kept (`{ answer }`); `{}` when none of them names anything. */
export const marksOf = (questions, answers) => {
	const marks = questions.map((one, i) => markOf(one, answers[i]?.answer));
	return marks.some((mark) => mark !== null) ? { marks } : {};
};

/** Whether the question with `mark` names the file `artifact`, and `commit` when one is
    given. */
export const isNamedIn = (mark, artifact, commit) =>
	(mark?.names ?? []).includes(nameHash(artifact)) &&
	(commit === undefined || mark.commits.some((id) => commit.startsWith(id)));

// ---- the questions that Odin writes ----

/** The label and the description of each choice (src/run-decision.ts offers them too). */
export const CHOICES = Object.freeze({
	accept: ["Accept", "The result is right as it is"],
	approve: ["Approve", "The contract is right as written"],
	changes: ["Request changes", "Say what must be different"],
});

const BUILD = [
	"Approve and build",
	"Its build starts without another question",
];
const NO_BUILD = ["Approve without the build", CHOICES.approve[1]];

/** `{ id, yes, question }`: the question `text` with its `choices`, the last of them the no,
    as AskUserQuestion takes it, and how many of its first options are a yes. */
const bound = (key, text, choices) => {
	const id = `${hashOf(JSON.stringify(key)).slice(0, 8)}.q`;
	const options = [...choices, CHOICES.changes].map(
		([label, description], at) => ({ label: numbered(label, at), description }),
	);
	return {
		id,
		yes: choices.length,
		question: { header: id, question: text, options },
	};
};

/** The two questions that ask for the approval of `artifact` as it is written now: the plain
    one, and the one that asks for its build too. Lines that an approval allows to be added
    make no other question. */
export const approveQuestions = (artifact) => {
	const name = nameOf(artifact);
	const key = [
		"approve",
		name,
		hashOf(contractText(readFileSync(artifact, "utf-8"))),
	];
	const text = `Do you approve ${name} as it is written now`;
	return [
		bound(key, `${text}?`, [CHOICES.approve]),
		bound([...key, "build"], `${text}, and does its build start?`, [
			BUILD,
			NO_BUILD,
		]),
	];
};

/** The question that asks to accept the slice file `artifact`, under the contract with `hash`,
    as it was built at `commit` (a full id), with `notes`, what the developer must see. */
export const acceptQuestion = ({ artifact, hash, commit, notes = [] }) => {
	const name = nameOf(artifact);
	const text = `Do you accept ${name} as it was built at commit ${commit.slice(0, 7)}?`;
	return bound(
		["accept", name, hash, commit, notes],
		[text, ...notes].join(" "),
		[CHOICES.accept],
	);
};
