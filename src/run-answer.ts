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
// An answer to several questions has one line for each: the question's header or text, `: `
// and the label or the developer's own words. Any other is refused before it is sent
// (unreadable).
//
// The window that asked may stand in another worktree. Its own hook then kept the answer
// there too, where it would look like an answer to whatever is recorded from there next,
// so it is dropped there once it is kept here (dropAnswerTo).
//
// Importable: answerRecord, unreadable, keepAnswer, withdrawAnswer, readAnswerOf, putAnswer, dropAnswer,
// dropAnswerTo, isAnswerTo, lateText, CHANGED_NOTE, Kept.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	ANSWER_WINDOW_MS,
	type LastAnswer,
	readLastAnswer,
} from "../skills/_shared/approval.mjs";
import { withKept } from "../skills/_shared/kept-answer.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { forgetNoes, keepAnswers } from "../skills/_shared/said-answers.mjs";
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

/** `text` as it is compared: the window shows a question on one line, and may write an
    accent as one character or as two. */
const compared = (text: unknown): string => plain(String(text)).normalize();

/** What may name each of `questions` at the start of a line: its text, and its header where
    that is no name of another one. */
const namesOf = (questions: readonly unknown[]): readonly string[][] => {
	const all = questions.map((one) => {
		const { question, header } = Object(one) as Asked;
		return [compared(question), compared(header ?? "")] as const;
	});
	return all.map(([text, header], i) => {
		const isShared = all.some(
			(names, at) => at !== i && names.includes(header),
		);
		return header === "" || isShared ? [text] : [text, header];
	});
};

/** How much of `line` says which question it answers: one of `names`, and `: ` or ` = `. */
const startOf = (line: string, names: readonly string[]): number =>
	Math.max(
		0,
		...names
			.flatMap((name) => [`${name}: `, `${name} = `])
			.filter((start) => line.startsWith(start))
			.map(({ length }) => length),
	);

/** A line of an answer, and the words of it after the name of its question. */
type Line = { readonly line: string; readonly words: string };

/** What an answer says: per question the lines for it, and the lines that name none. */
type Answer = {
	readonly own: readonly (readonly Line[])[];
	readonly unnamed: readonly string[];
};

/** `answer` to `questions`, read. A line is for the question with the longest name at its
    start. The only question may be answered without a name: each line is for it. */
const readAnswer = (answer: string, questions: readonly unknown[]): Answer => {
	const names = namesOf(questions);
	const noise = ["", CHANGED_NOTE, ...names.map(([text]) => text)];
	const lines = answer
		.split("\n")
		.map(compared)
		.filter((line) => !noise.includes(line))
		.map((line) => {
			const starts = names.map((some) => startOf(line, some));
			return { line, starts, start: Math.max(...starts) };
		});
	const isOnly = questions.length === 1;
	return {
		own: names.map((_, i) =>
			lines
				.filter(
					({ starts, start }) => isOnly || (start > 0 && starts[i] === start),
				)
				.map(({ line, start }) => ({ line, words: line.slice(start) })),
		),
		unnamed: lines.flatMap(({ line, start }) => (start > 0 ? [] : [line])),
	};
};

/** The label of `options` that the one line in `own` gives, alone or after the question's
    name; else `other`. A label beside other words, on its line or on another, is none: "not
    Old" is no "Old". */
const labelIn = ({ options }: Asked, own: readonly Line[]): string => {
	const [said] = own;
	if (said === undefined || own.length !== 1) return "other";
	const given = [said.line, said.words];
	const labels = (Array.isArray(options) ? options : [])
		.map((option) => String(Object(option).label ?? ""))
		.filter((label) => label !== "" && given.includes(compared(label)));
	return labels.length === 1 ? String(labels[0]) : "other";
};

/** Why the answer to several questions in `asked` cannot be told apart, with the lines to
    give instead; null when it can, and for one question, which takes any words. Each of
    several needs its line: one kept as `other` would take the place of the pick that the
    developer made in the window. */
export const unreadable = (
	asked: string,
	answer: string,
): { readonly why: string; readonly form: readonly string[] } | null => {
	const questions = listOf(asked) ?? [];
	if (questions.length < 2) return null;
	const names = namesOf(questions).map((some) => some.at(-1) ?? "");
	const { own, unnamed } = readAnswer(answer, questions);
	const missing = names.filter((_, i) => own[i]?.length === 0);
	const [line] = unnamed;
	if (line === undefined && missing.length === 0) return null;
	return {
		why:
			line === undefined
				? `no line answers ${missing.map((name) => `"${name}"`).join(", ")}`
				: `the line "${line}" names none of them`,
		form: names.map(
			(name) => `${name}: <the label they picked, or their own words>`,
		),
	};
};

const hashOf = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

const recordOf = (asked: unknown, own: readonly Line[]) => {
	const fields = Object(asked) as Asked;
	const { question, header } = fields;
	const text = typeof question === "string" ? question : "";
	return {
		header: typeof header === "string" ? header : null,
		question_sha256: hashOf(text),
		answer: labelIn(fields, own),
	};
};

/** The answer to `asked` in the form that is kept. */
export const answerRecord = (given: Given): Kept => {
	const { asked, askedAt, answer, now } = given;
	const questions = listOf(asked) ?? [{ question: asked }];
	const { own } = readAnswer(answer, questions);
	return {
		at: new Date(now).toISOString(),
		question_at: askedAt,
		questions: questions.map((one, i) => recordOf(one, own[i] ?? [])),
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
	if (last.before === undefined) rmSync(fileOf(repo), { force: true });
	else putAnswer(repo, last.before);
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

/** Removes the human answer of `repo`'s worktree when it is to the questions `asked`. */
export const dropAnswerTo = (
	repo: Pick<Repo, "gitDir"> & Partial<Pick<Repo, "commonDir" | "root">>,
	asked: string,
): void => {
	const { last } = readAnswerOf(repo);
	if (last !== undefined && isAnswerTo(last.questions, asked))
		dropAnswer(repo, last);
	const { commonDir, root } = repo;
	if (commonDir !== undefined && root !== undefined)
		forgetNoes(commonDir, realPosix(root), (no) => isAnswerTo([no], asked));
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

/** Writes the answer that the session `id` got to the questions `asked`. A decision kept there
    goes on with it (skills/_shared/kept-answer.mjs). What it says to a question of Odin's is
    kept for good (skills/_shared/said-answers.mjs). */
export const keepAnswer = (
	repo: Repo,
	id: string,
	kept: Kept,
	asked: string | null,
): void => {
	const who = { at: kept.at, session_id: id, worktree: realPosix(repo.root) };
	const given = kept.questions.map(({ answer }) => answer);
	const questions = asked === null ? [] : (listOf(asked) ?? []);
	keepAnswers(repo.commonDir, who, questions, given);
	if (isNewer(fileOf(repo), kept)) return;
	const own = { ...kept, session_id: id, worktree: repo.root };
	putAnswer(repo, withKept(own, readAnswerOf(repo).last));
};
