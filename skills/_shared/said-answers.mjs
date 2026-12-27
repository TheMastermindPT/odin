// said-answers.mjs: what the developer answered to a question that Odin wrote
// (bound-question.mjs), and every "Request changes", whoever asked. Each answer is a file of
// its own in `<git-common-dir>/odin/answers/`, never changed again: windows that answer at the
// same time write different files, so none is lost, and every worktree reads them all.
//   { at, session_id, worktree, header, question_sha256, answer, said, kind, items }
// `said` is
//   yes    one of the options that Odin wrote as a yes;
//   no     the option after those, or "Request changes" in any question;
//   typed  words of their own, an option that a session added, or a panel whose options are
//          not Odin's in Odin's order. It is no answer: the question is asked again.
// `items` is what the question covered, null for one that Odin did not write, or whose file
// (bound-question.mjs) is gone or damaged: such an answer may be a no to anything, so every
// question is asked again. No question is kept as text. The hook (hooks/record-cycle-event.mjs) and
// src/run-answer.ts write them, approval.mjs reads them.
//
// Importable: keepAnswers, answersIn, forgetNoes, SAID_WINDOW_MS.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isChangesLabel } from "./answer-scope.mjs";
import {
	dropOlder,
	isQuestionId,
	questionAt,
	writeWhole,
} from "./bound-question.mjs";

/** How long such an answer counts. Its question says what it is about, so it does not get
    old in minutes; a day bounds what nobody remembers. */
export const SAID_WINDOW_MS = 24 * 60 * 60_000;

const folderOf = (commonDir) => join(commonDir, "odin", "answers");

const labelsOf = (asked) =>
	(Array.isArray(asked?.options) ? asked.options : []).map((option) =>
		String(option?.label ?? ""),
	);

const numberOf = (label) => {
	const found = /^\s*(\d+)\s*[.)]/.exec(label);
	return found === null ? null : Number(found[1]);
};

const bare = (label) =>
	label.replace(/^\s*\d+\s*[.)]\s*/, "").replace(/ \(recommended\)$/i, "");

/** Whether `label` shows that it is Odin's option at the place `at` of `own`: by its number,
    or without one by Odin's own word. A translated label needs the number, for its place alone
    shows nothing. It is not another option of Odin's, and adds no condition to its own. */
const isInPlace = (label, at, own) => {
	const number = numberOf(label);
	const words = bare(label).toLowerCase();
	const names = own.map((option) => bare(option).toLowerCase());
	const named = names.indexOf(words);
	if (named !== -1) return named === at && [null, at + 1].includes(number);
	return (
		number === at + 1 &&
		!names.some((name) =>
			[",", ";", ":", " but "].some((next) => words.startsWith(name + next)),
		)
	);
};

/** Whether `labels` begins with the options `own` in their order. */
const isAsWritten = (labels, own) =>
	labels.length >= own.length &&
	own.every((_, at) => isInPlace(labels[at], at, own));

/** What was picked or typed as `given` for `asked`, one by one. */
const picksIn = (asked, given) => {
	if (Array.isArray(given)) return given.map(String);
	const isOne = asked?.multiSelect !== true || labelsOf(asked).includes(given);
	return isOne ? [String(given)] : String(given).split(/\s*,\s*/);
};

/** What `picks` say to the question `kept`, shown as `asked`. */
const saidTo = ({ yes, question }, asked, picks) => {
	if (picks.some(isChangesLabel)) return "no";
	const labels = labelsOf(asked);
	const at = picks.length === 1 ? labels.indexOf(picks[0]) : -1;
	const own = labelsOf(question);
	if (at === -1 || !isAsWritten(labels, own)) return "typed";
	if (at < yes) return "yes";
	return at < own.length ? "no" : "typed";
};

/** The panel question `asked` and what was picked, without its text or typed words. */
const shownAs = (asked, picks) => {
	const labels = labelsOf(asked);
	const { header, question = "" } = Object(asked);
	return {
		header: typeof header === "string" ? header : null,
		question_sha256: createHash("sha256")
			.update(String(question))
			.digest("hex"),
		answer: picks
			.map((pick) => (labels.includes(pick) ? pick : "other"))
			.join(", "),
	};
};

/** What is kept of the answer `given` to `asked`; null for one that says nothing here. */
const recordOf = (commonDir, asked, given) => {
	if ([undefined, null, ""].includes(given)) return null;
	const kept = questionAt(commonDir, asked?.header);
	const picks = picksIn(asked, given);
	const shown = shownAs(asked, picks);
	if (kept !== null) {
		const { kind, items } = kept;
		return { ...shown, said: saidTo(kept, asked, picks), kind, items };
	}
	const said = picks.some(isChangesLabel) ? "no" : "typed";
	const isKept = said === "no" || isQuestionId(shown.header);
	return isKept ? { ...shown, said, kind: null, items: null } : null;
};

/** Keeps the answers of a panel: `given[i]` is what was picked or typed for `questions[i]`.
    `who` is `{ at, session_id, worktree }`. Throws when one cannot be written. */
export const keepAnswers = (commonDir, who, questions, given) => {
	const folder = folderOf(commonDir);
	const records = questions
		.map((asked, i) => recordOf(commonDir, asked, given[i]))
		.filter((record) => record !== null);
	for (const record of records)
		writeWhole(join(folder, `${randomUUID()}.json`), { ...who, ...record });
	if (records.length > 0) dropOlder(folder, 2 * SAID_WINDOW_MS);
};

const readAnswer = (file) => {
	try {
		const answer = JSON.parse(readFileSync(file, "utf-8"));
		if (!Number.isNaN(Date.parse(answer.at))) return { file, ...answer };
	} catch (error) {
		// Another process removed one that is too old.
		if (error.code === "ENOENT") return null;
	}
	throw new Error(
		`cannot read ${file}: it may hold a no; delete it, then ask the developer again`,
	);
};

/** Every kept answer. Throws when one cannot be read: it may be a no. */
export const answersIn = (commonDir) => {
	const folder = folderOf(commonDir);
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => name.endsWith(".json"))
		.map((name) => readAnswer(join(folder, name)))
		.filter((answer) => answer !== null);
};

/** Removes each no in the window at `worktree` that `isIt(answer)` says was given on to the
    worktree it is about, and that Odin's question does not say itself. */
export const forgetNoes = (commonDir, worktree, isIt) => {
	for (const answer of answersIn(commonDir))
		if (answer.items === null && answer.worktree === worktree && isIt(answer))
			rmSync(answer.file, { force: true });
};
