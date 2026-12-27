// run-show.ts: the words of a session of `odin run` (run.ts) as lines for the window that
// runs it, its questions (run-question.ts) for a person and for a program, and the answer
// as the session gets it. A question is named by its id, `ba0a70fa.4`: the start of the
// session's id, and the turn that asked.
//
// Importable: idOf, answerTo, answerWith, ASKS_FIRST, Question, plain, wordLines, readable, questionText, answerPrompt.

import { stripVTControlCharacters } from "node:util";
import type { Turn } from "./run-host.ts";
import { listOf, QUESTION } from "./run-question.ts";

const SHORT = 8;

export const idOf = ({ id, turn }: Turn): string =>
	`${id.slice(0, SHORT)}.${turn}`;

/** The command that gives the words `text` as the answer to `id`, a decision of the
    feature that the call `named` (`--feature <slug>`), if any. */
export const answerTo = (
	id: string,
	text = "<text>",
	named: readonly string[] = [],
): string =>
	["odin run", `--answer-to=${id}`, `--answer="${text}"`, ...named].join(" ");

/** The command that gives the words `text` to the session of `turn`. */
export const answerWith = (turn: Turn, text?: string): string =>
	answerTo(idOf(turn), text);

/** What follows "run odin run again to start the step anew" when the session it was in
    may have done some of it (run-interrupted.ts). */
export const ASKS_FIRST = " (it asks first when the session did some work)";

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

/** `text` with the number of the option `index` before it, unless it brings it, as the
    options of a decision do (run-decision.ts). */
const withNumber = (text: string, index: number): string => {
	const number = `${index + 1}. `;
	return text.startsWith(number) ? text : `${number}${text}`;
};

const optionLine = (option: unknown, index: number): string => {
	const { label, description } = Object(option) as Fields;
	const detail = typeof description === "string" ? `: ${description}` : "";
	return `   ${plain(withNumber(`${String(label ?? option)}${detail}`, index))}`;
};

const questionLines = (asked: unknown): readonly string[] => {
	const { question, options } = Object(asked) as Fields;
	const lines = Array.isArray(options) ? options.map(optionLine) : [];
	const [first = "", ...more] = String(question ?? JSON.stringify(asked)).split(
		"\n",
	);
	return [
		` ? ${plain(first)}`,
		...more.map((line) => `   ${plain(line)}`),
		...lines,
	];
};

/** The questions `asked` as the lines a person reads. */
export const readable = (asked: string): readonly string[] =>
	listOf(asked)?.flatMap(questionLines) ??
	asked.split("\n").map((line) => ` ? ${plain(line)}`);

/** Questions with the id that an answer names, and how it is given when that is not
    `--answer-to`. */
export type Question = {
	readonly id: string;
	readonly asked: string;
	readonly how?: string;
};

/** The questions for a person, and once more on one line for a program. */
export const questionText = ({ id, asked, how }: Question): string =>
	[
		...readable(asked),
		how ?? `Answer with ${answerTo(id)}`,
		`${QUESTION} ${plain(asked)}`,
		"",
	].join("\n");

/** What the session that asked gets as its next message. */
export const answerPrompt = (answer: string): string =>
	`The developer answers, in the window that runs odin run:\n\n${answer}\n\nGo on with your step from there.`;
