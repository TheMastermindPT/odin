// run-answer.ts: keeps the developer's answer to a session of `odin run` (run.ts) as the
// latest human answer of the worktree, `<git-dir>/odin/last-answer.json`, in the shape the
// cycle hook writes (hooks/record-cycle-event.mjs) and approval.mjs reads. Those sessions
// have no AskUserQuestion, so the hook never sees their answers, and an approval or a
// decision recorded there would have no human answer behind it. Like the hook it keeps the
// label that was picked, or `other`: never the question's text or the answer's.
//
// The answer is read into that form when it is given (answerRecord), goes into the run log
// with its turn, and is written here once Claude starts on that turn (keepAnswer), before
// the session can act on it. A turn that then fails before the model said or did anything
// takes it back (withdrawAnswer): what stands as the human answer is never one that no
// session heard.
//
// The window that asked may stand in another worktree. Its own hook then kept the answer
// there too, where it would look like an answer to whatever is recorded from there next,
// so it is dropped there once it is kept here (dropAnswerTo).
//
// Importable: answerRecord, keepAnswer, withdrawAnswer, readAnswerOf, putAnswer, dropAnswer,
// takeAnswer, dropAnswerTo, isAnswerTo, lateText, CHANGED_NOTE, Kept.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	ANSWER_WINDOW_MS,
	type LastAnswer,
	readLastAnswer,
} from "../skills/_shared/approval.mjs";
import { marksOf } from "../skills/_shared/bound-question.mjs";
import { chained, chainOf, withKept } from "../skills/_shared/kept-answer.mjs";
import { listOf } from "./run-question.ts";
import { plain } from "./run-show.ts";
import type { Repo } from "./status-git.ts";

/** The line that skills/_shared/odin-commands.md adds to an answer after the contract
    changed. It is the one addition that leaves a picked label as it is. */
export const CHANGED_NOTE =
	"The contract changed: read the changed files again.";

type Given = {
	/** What the session asked and when (ISO), and the answer. */
	readonly asked: string;
	readonly askedAt: string | null;
	readonly answer: string;
	/** When it was answered (ms). */
	readonly now: number;
};

/** An answer as it is kept: when it was given, when its question was asked (acceptance.mjs
    looks at that), and per question the label or `other`, with what it named
    (skills/_shared/bound-question.mjs). */
export type Kept = {
	readonly at: string;
	readonly question_at: string | null;
	readonly questions: LastAnswer["questions"];
	readonly marks?: NonNullable<LastAnswer["marks"]>;
};

type Asked = { readonly [field: string]: unknown };

/** The lines of an answer that say something; none when they cannot be told apart. */
type Answer = { readonly lines: readonly string[]; readonly isOnly: boolean };

/** `text` as it is compared: the window shows a question on one line, and may write an
    accent as one character or as two. */
const compared = (text: unknown): string => plain(String(text)).normalize();

/** `answer` to `questions`, read. With several of them, a line that names none may take
    back any of them, so then no line counts. */
const readAnswer = (answer: string, questions: readonly unknown[]): Answer => {
	const names = questions.map((one) => compared(Object(one).question));
	const lines = answer
		.split("\n")
		.map(compared)
		.filter((line) => !["", CHANGED_NOTE, ...names].includes(line));
	const isOnly = questions.length === 1;
	const isNamed = (line: string): boolean =>
		names.some((name) => line.startsWith(`${name}: `));
	return { lines: isOnly || lines.every(isNamed) ? lines : [], isOnly };
};

/** The label of `options` that the one line of `answer` for this question gives, after the
    question's text or, for the only question, alone; else `other`. A label beside other
    words, on its line or on another, is none: "not Old" is no "Old". */
const labelIn = (
	{ question, options }: Asked,
	{ lines, isOnly }: Answer,
): string => {
	const start = `${compared(question)}: `;
	const own = lines.filter((line) => isOnly || line.startsWith(start));
	if (own.length !== 1) return "other";
	const [line = ""] = own;
	const given = line.startsWith(start) ? line.slice(start.length) : line;
	const labels = (Array.isArray(options) ? options : [])
		.map((option) => String(Object(option).label ?? ""))
		.filter((label) => label !== "" && compared(label) === given);
	return labels.length === 1 ? String(labels[0]) : "other";
};

const hashOf = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

const recordOf = (asked: unknown, answer: Answer) => {
	const fields = Object(asked) as Asked;
	const { question, header } = fields;
	const text = typeof question === "string" ? question : "";
	return {
		header: typeof header === "string" ? header : null,
		question_sha256: hashOf(text),
		answer: labelIn(fields, answer),
	};
};

/** The answer to `asked` in the form that is kept. */
export const answerRecord = (given: Given): Kept => {
	const { asked, askedAt, answer, now } = given;
	const questions = listOf(asked) ?? [{ question: asked }];
	const read = readAnswer(answer, questions);
	const kept = questions.map((question) => recordOf(question, read));
	return {
		at: new Date(now).toISOString(),
		question_at: askedAt,
		questions: kept,
		...marksOf(questions, kept),
	};
};

const fileOf = ({ gitDir }: Pick<Repo, "gitDir">): string =>
	join(gitDir, "odin", "last-answer.json");

/** The human answer kept in the worktree of `repo` (approval.mjs readLastAnswer). */
export const readAnswerOf = (
	repo: Pick<Repo, "gitDir">,
): ReturnType<typeof readLastAnswer> => readLastAnswer(fileOf(repo));

/** Writes `last` as the human answer of `repo`'s worktree, through a temp file so that no
    reader sees half of it. */
export const putAnswer = (
	repo: Pick<Repo, "gitDir">,
	last: LastAnswer,
): void => {
	const file = fileOf(repo);
	mkdirSync(dirname(file), { recursive: true });
	const next = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(next, JSON.stringify(last));
		renameSync(next, file);
	} finally {
		rmSync(next, { force: true });
	}
};

/** Removes the human answer of `repo`'s worktree while it is still `gone`. The decision that
    it carried (skills/_shared/kept-answer.mjs) stands there again. */
export const dropAnswer = (
	repo: Pick<Repo, "gitDir">,
	gone: Pick<LastAnswer, "at" | "session_id">,
): void => {
	const { last } = readAnswerOf(repo);
	if (last?.at !== gone.at || last.session_id !== gone.session_id) return;
	putOrDrop(repo, last.before);
};

const putOrDrop = (
	repo: Pick<Repo, "gitDir">,
	last: LastAnswer | undefined,
): void => {
	if (last === undefined) rmSync(fileOf(repo), { force: true });
	else putAnswer(repo, last);
};

/** Takes the answer to the decision `id` out of `last`, the human answer of `repo`'s
    worktree. What the same panel said of something that it names stays: without that no, an
    earlier yes would count again. */
export const takeAnswer = (
	repo: Pick<Repo, "gitDir">,
	last: LastAnswer,
	id: string,
): void => {
	const { questions, marks = [] } = last;
	const kept = questions.flatMap((question, i) => {
		const mark = marks[i] ?? null;
		return mark === null || question.header === id ? [] : [{ question, mark }];
	});
	if (kept.length === 0) dropAnswer(repo, last);
	else
		putAnswer(repo, {
			...last,
			questions: kept.map(({ question }) => question),
			marks: kept.map(({ mark }) => mark),
		});
};

/** Whether `questions`, as a hook keeps them, are all among the questions `asked`. A
    window may have shown them on one line. */
export const isAnswerTo = (
	questions: readonly { readonly question_sha256: string | null }[],
	asked: string,
): boolean => {
	const hashes = new Set<string | null>(
		(listOf(asked) ?? [{ question: asked }])
			.map((one) => String(Object(one).question ?? ""))
			.flatMap((text) => [hashOf(text), hashOf(plain(text))]),
	);
	return (
		questions.length > 0 &&
		questions.every((one) => hashes.has(one.question_sha256))
	);
};

/** Removes the human answers of `repo`'s worktree that are to the questions `asked`, also
    one that a later answer carries. */
export const dropAnswerTo = (
	repo: Pick<Repo, "gitDir">,
	asked: string,
): void => {
	const chain = chainOf(readAnswerOf(repo).last);
	const left = chain.filter(({ questions }) => !isAnswerTo(questions, asked));
	if (left.length < chain.length) putOrDrop(repo, chained(left));
};

/** Why the answer `last` does not count any more: when it was given. */
export const lateText = ({ at }: Pick<LastAnswer, "at">): string =>
	`was given at ${at}, and only one of the last ${ANSWER_WINDOW_MS / 60_000} min counts`;

/** Whether the human answer in `file` is as new as `kept`, such as one the developer gave
    in a window of the worktree since. */
const isNewer = (file: string, { at }: Kept): boolean => {
	const { last } = readLastAnswer(file);
	return last !== undefined && Date.parse(last.at) >= Date.parse(at);
};

/** Takes back the answer that keepAnswer wrote for the session `id`, which did not hear it
    after all. Of what was there before only a kept decision comes back. */
export const withdrawAnswer = (repo: Repo, id: string, { at }: Kept): void =>
	dropAnswer(repo, { at, session_id: id });

/** Writes the answer that the session `id` got. A decision kept there goes on with it
    (skills/_shared/kept-answer.mjs). */
export const keepAnswer = (repo: Repo, id: string, kept: Kept): void => {
	if (isNewer(fileOf(repo), kept)) return;
	const own = { ...kept, session_id: id, worktree: repo.root };
	putAnswer(repo, withKept(own, readAnswerOf(repo).last));
};
