// run-question.ts: finds the questions in the words of a session of `odin run` (run.ts).
// A session is told to end its turn with a line `ODIN-QUESTION <json>` (run-host.ts), the
// JSON being the input of AskUserQuestion. What it writes may differ, and no question may
// be lost: the marker counts anywhere in its words, every marker counts, the JSON may take
// several lines or stand in a code fence, and what is no such JSON is taken as it came.
// How a question is shown is run-show.ts.
//
// Importable: QUESTION, listOf, questionsIn, joined, wordsOf.

/** What starts a session's question. */
export const QUESTION = "ODIN-QUESTION";

type Fields = { readonly [field: string]: unknown };

/** The questions of the JSON text `json`, or null when it is no such input. */
export const listOf = (json: string): readonly unknown[] | null => {
	try {
		const { questions } = Object(JSON.parse(json)) as Fields;
		return Array.isArray(questions) && questions.length > 0 ? questions : null;
	} catch {
		return null;
	}
};

type Found = {
	readonly json: string;
	/** What stands around it. */
	readonly rest: string;
};

/** The first questions in `text` as one line of JSON, and the words around them. */
const jsonAt = (text: string): Found | null => {
	const start = text.indexOf("{");
	for (let end = text.indexOf("}", start); end > start; ) {
		const json = text.slice(start, end + 1);
		if (listOf(json) !== null)
			return {
				json: JSON.stringify(JSON.parse(json)),
				rest: `${text.slice(0, start)}\n${text.slice(end + 1)}`,
			};
		end = text.indexOf("}", end + 1);
	}
	return null;
};

const NO_WORDS = "the session marked a question and gave no words for it";

/** What follows one marker: the JSON on one line, or the words as they came. */
const questionOf = (text: string): string => {
	const words = text.replace(/^[\s:`*]*(?:json\b)?|[\s`*>-]*$/g, "").trim();
	return jsonAt(text)?.json ?? (words || NO_WORDS);
};

/** Every question in `text`, in order. */
export const questionsIn = (text: string): readonly string[] =>
	text.split(QUESTION).slice(1).map(questionOf);

/** The questions as one: one input of AskUserQuestion when each is one, else the words of
    all; null for none. */
export const joined = (asked: readonly string[]): string | null => {
	const all = [...new Set(asked)];
	const lists = all.map(listOf);
	if (all.length < 2) return all[0] ?? null;
	return lists.includes(null)
		? all.join("\n")
		: JSON.stringify({ questions: lists.flat() });
};

/** `text` without its questions: every word that is in no question. */
export const wordsOf = (text: string): string => {
	const [first = "", ...others] = text.split(QUESTION);
	return [first, ...others.map((other) => jsonAt(other)?.rest ?? "")]
		.flatMap((part) => part.split(/\r?\n/))
		.map((line) => line.trimEnd())
		.filter((line) => !/^[\s`*>:-]*(?:json)?$/.test(line))
		.join("\n");
};
