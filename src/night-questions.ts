// night-questions.ts: the questions on the night's list. hooks/night-question.mjs keeps the
// input of AskUserQuestion as the text of the line, so a question can be asked again; what
// of it was not kept (a preview, the end of a long text) stands in the line's note. One
// that cannot be read back gives null, for the list to name the line.
//
// Importable: Question, QUESTIONS_SCHEMA, questionsIn, questionLines.

import { schema } from "./contract.ts";

type Option = { readonly label: string; readonly description: string };

export type Question = {
	readonly question: string;
	readonly header: string;
	readonly multiSelect: boolean;
	readonly options: readonly Option[];
};

const TEXT = schema.string();

export const QUESTIONS_SCHEMA = schema.array(
	schema.object({
		question: TEXT,
		header: TEXT,
		multiSelect: schema.boolean(),
		options: schema.array(schema.object({ label: TEXT, description: TEXT })),
	}),
);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const isOption = (value: unknown): value is Option =>
	isObject(value) &&
	typeof value.label === "string" &&
	typeof value.description === "string";

const isQuestion = (value: unknown): value is Question =>
	isObject(value) &&
	typeof value.question === "string" &&
	typeof value.header === "string" &&
	typeof value.multiSelect === "boolean" &&
	Array.isArray(value.options) &&
	value.options.every(isOption);

/** The questions in the input `text` of AskUserQuestion, or null when it holds none that
    can be read. */
export const questionsIn = (text: string): readonly Question[] | null => {
	try {
		const input: unknown = JSON.parse(text);
		const questions = isObject(input) ? input.questions : null;
		return Array.isArray(questions) && questions.every(isQuestion)
			? questions
			: null;
	} catch {
		return null;
	}
};

/** Each question with its options, a line each. */
export const questionLines = (questions: readonly Question[]): string[] =>
	questions.flatMap(({ header, question, options }) => [
		`${header}: ${question}`,
		...options.map(({ label, description }) => `- ${label}: ${description}`),
	]);
