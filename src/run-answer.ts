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
// How an interrupted step goes on (run-decision.ts) proves nothing, so it is kept apart, in
// `run-choice.json` beside that file. The hook wrote it as the latest answer first, with
// the one it `replaced`, which comes back (takeBackAnswer).
//
// Importable: answerRecord, keepAnswer, withdrawAnswer, readAnswerOf, putAnswer, dropAnswer,
// dropAnswerTo, takeBackAnswer, CHOICE_FILE, CHANGED_NOTE, Kept.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type LastAnswer,
	readLastAnswer,
} from "../skills/_shared/approval.mjs";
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
    looks at that), and per question the label or `other`. */
export type Kept = {
	readonly at: string;
	readonly question_at: string | null;
	readonly questions: LastAnswer["questions"];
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
	return {
		at: new Date(now).toISOString(),
		question_at: askedAt,
		questions: questions.map((question) => recordOf(question, read)),
	};
};

const ANSWER_FILE = "last-answer.json";
/** Where the choice how an interrupted step goes on is kept. */
export const CHOICE_FILE = "run-choice.json";
type AnswerFile = typeof ANSWER_FILE | typeof CHOICE_FILE;

const fileOf = (
	{ gitDir }: Pick<Repo, "gitDir">,
	name: AnswerFile = ANSWER_FILE,
): string => join(gitDir, "odin", name);

/** The human answer kept in the worktree of `repo` (approval.mjs readLastAnswer), or the
    choice kept in the file `name`. */
export const readAnswerOf = (
	repo: Pick<Repo, "gitDir">,
	name?: AnswerFile,
): ReturnType<typeof readLastAnswer> => readLastAnswer(fileOf(repo, name));

/** Writes `last` as the human answer of `repo`'s worktree, or into the file `name`, through
    a temp file so that no reader sees half of it. */
export const putAnswer = (
	repo: Pick<Repo, "gitDir">,
	last: LastAnswer,
	name?: AnswerFile,
): void => {
	const file = fileOf(repo, name);
	mkdirSync(dirname(file), { recursive: true });
	const next = `${file}.${process.pid}.tmp`;
	try {
		writeFileSync(next, JSON.stringify(last));
		renameSync(next, file);
	} finally {
		rmSync(next, { force: true });
	}
};

/** Removes the human answer of `repo`'s worktree while it is still `gone`. */
export const dropAnswer = (
	repo: Pick<Repo, "gitDir">,
	gone: LastAnswer,
): void => {
	const { last } = readAnswerOf(repo);
	if (last?.at === gone.at && last.session_id === gone.session_id)
		rmSync(fileOf(repo), { force: true });
};

/** Puts back the human answer of `repo`'s worktree that `gone` replaced, while it is still
    `gone`; removes `gone` when it replaced none. */
export const takeBackAnswer = (
	repo: Pick<Repo, "gitDir">,
	gone: LastAnswer,
): void => {
	const { last } = readAnswerOf(repo);
	if (last?.at !== gone.at || last.session_id !== gone.session_id) return;
	if (gone.replaced === undefined) dropAnswer(repo, gone);
	else putAnswer(repo, gone.replaced);
};

/** Removes the human answer of `repo`'s worktree when it is to the questions `asked`. A
    window may have shown them on one line. */
export const dropAnswerTo = (
	repo: Pick<Repo, "gitDir">,
	asked: string,
): void => {
	const { last } = readAnswerOf(repo);
	if (last === undefined || last.questions.length === 0) return;
	const hashes = new Set(
		(listOf(asked) ?? [{ question: asked }])
			.map((one) => String(Object(one).question ?? ""))
			.flatMap((text) => [hashOf(text), hashOf(plain(text))]),
	);
	if (last.questions.every((one) => hashes.has(one.question_sha256)))
		dropAnswer(repo, last);
};

/** Whether the human answer in `file` is as new as `kept`, such as one the developer gave
    in a window of the worktree since. */
const isNewer = (file: string, { at }: Kept): boolean => {
	const { last } = readLastAnswer(file);
	return last !== undefined && Date.parse(last.at) >= Date.parse(at);
};

/** Takes back the answer that keepAnswer wrote for the session `id`, which did not hear it
    after all. The one before it does not come back: it was to an older question. */
export const withdrawAnswer = (repo: Repo, id: string, { at }: Kept): void => {
	const file = fileOf(repo);
	const { last } = readLastAnswer(file);
	if (last?.session_id === id && last.at === at) rmSync(file);
};

/** Writes the answer that the session `id` got. */
export const keepAnswer = (repo: Repo, id: string, kept: Kept): void => {
	if (isNewer(fileOf(repo), kept)) return;
	putAnswer(repo, { ...kept, session_id: id, worktree: repo.root });
};
