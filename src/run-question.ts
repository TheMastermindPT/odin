// run-question.ts: how `odin run` (run.ts) shows the questions a session left, and how it
// gives the answer back. The questions come as the session wrote them: the input of
// AskUserQuestion as JSON, or any other text, which is shown as it came, so that no
// question is ever lost.
//
// Importable: ANSWER_WITH, questionText, answerPrompt.

import { plain, QUESTION } from "./run-host.ts";

export const ANSWER_WITH = "odin run --answer <text>";

type Fields = { readonly [field: string]: unknown };

const optionLine = (option: unknown, index: number): string => {
	const { label, description } = Object(option) as Fields;
	const detail = typeof description === "string" ? `: ${description}` : "";
	return `   ${index + 1}. ${plain(`${String(label ?? option)}${detail}`)}`;
};

const questionLines = (asked: unknown): readonly string[] => {
	const { question, options } = Object(asked) as Fields;
	const lines = Array.isArray(options) ? options.map(optionLine) : [];
	return [` ? ${plain(String(question))}`, ...lines];
};

const readable = (asked: string): readonly string[] => {
	try {
		const { questions } = JSON.parse(asked) as Fields;
		if (Array.isArray(questions) && questions.length > 0)
			return questions.flatMap(questionLines);
	} catch {
		// Shown as it came.
	}
	return [` ? ${plain(asked)}`];
};

/** The questions `asked` for a person, and once more on one line for a program. */
export const questionText = (asked: string): string =>
	[
		...readable(asked),
		`Answer with ${ANSWER_WITH}`,
		`${QUESTION} ${asked}`,
		"",
	].join("\n");

/** What the session that asked gets as its next message. */
export const answerPrompt = (answer: string): string =>
	`The developer answers, in the window that runs odin run:\n\n${answer}\n\nGo on with your step from there.`;
