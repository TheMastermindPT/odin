// run-show.ts: the words of a session of `odin run` (run.ts) as lines for the window that
// runs it, its questions (run-question.ts) for a person and for a program, and the answer
// as the session gets it.
//
// Importable: ANSWER_WITH, plain, wordLines, readable, questionText, answerPrompt.

import { stripVTControlCharacters } from "node:util";
import { listOf, QUESTION } from "./run-question.ts";

export const ANSWER_WITH = 'odin run --answer="<text>"';

/** `text` on one line, without control characters: it is printed on a terminal. */
export const plain = (text: string): string =>
	stripVTControlCharacters(text).replace(/\s+/g, " ").trim();

type Fields = { readonly [field: string]: unknown };

const MAX_WORDS = 4_000;

/** The last words of a session as printed lines, each behind a bar. */
export const wordLines = (text: string): readonly string[] => {
	const words = stripVTControlCharacters(text).trim();
	if (words === "") return [];
	const shown =
		words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS)}…` : words;
	return shown.split(/\r?\n/).map((line) => ` | ${line}`.trimEnd());
};

const optionLine = (option: unknown, index: number): string => {
	const { label, description } = Object(option) as Fields;
	const detail = typeof description === "string" ? `: ${description}` : "";
	return `   ${index + 1}. ${plain(`${String(label ?? option)}${detail}`)}`;
};

const questionLines = (asked: unknown): readonly string[] => {
	const { question, options } = Object(asked) as Fields;
	const lines = Array.isArray(options) ? options.map(optionLine) : [];
	return [` ? ${plain(String(question ?? JSON.stringify(asked)))}`, ...lines];
};

/** The questions `asked` as the lines a person reads. */
export const readable = (asked: string): readonly string[] =>
	listOf(asked)?.flatMap(questionLines) ??
	asked.split("\n").map((line) => ` ? ${plain(line)}`);

/** The questions `asked` for a person, and once more on one line for a program. */
export const questionText = (asked: string): string =>
	[
		...readable(asked),
		`Answer with ${ANSWER_WITH}`,
		`${QUESTION} ${plain(asked)}`,
		"",
	].join("\n");

/** What the session that asked gets as its next message. */
export const answerPrompt = (answer: string): string =>
	`The developer answers, in the window that runs odin run:\n\n${answer}\n\nGo on with your step from there.`;
