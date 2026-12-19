// run-answer.ts: keeps the developer's answer to a session of `odin run` (run.ts) as the
// latest human answer of the worktree, `<git-dir>/odin/last-answer.json`, in the shape the
// cycle hook writes (hooks/record-cycle-event.mjs) and approval.mjs reads. Those sessions
// have no AskUserQuestion, so the hook never sees their answers, and an approval or a
// decision recorded there would have no human answer behind it. Like the hook it keeps the
// label that was picked, or `other`: never the question's text or the answer's.
//
// The answer is read into that form when it is given (answerRecord), goes into the run log
// with its turn, and is written here only once Claude got it (keepAnswer): what stands as
// the human answer is never one that no session heard.
//
// Importable: answerRecord, keepAnswer, Kept.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readLastAnswer } from "../skills/_shared/approval.mjs";
import { listOf } from "./run-question.ts";
import { plain } from "./run-show.ts";
import type { Repo } from "./status-git.ts";

type Given = {
	/** What the session asked, and the answer. */
	readonly asked: string;
	readonly answer: string;
	/** When it was answered (ms). */
	readonly now: number;
};

/** An answer as it is kept: when it was given, and per question the label or `other`. */
export type Kept = {
	readonly at: string;
	readonly questions: readonly unknown[];
};

type Asked = { readonly [field: string]: unknown };

type Answer = { readonly answer: string; readonly isOnly: boolean };

/** `text` as it is compared: the window shows a question on one line, and may write an
    accent as one character or as two. */
const compared = (text: unknown): string => plain(String(text)).normalize();

/** The label of `options` that a line of `answer` gives after the question's text, or that
    is all of the answer to the only question; else `other`. A label beside other words is
    none: "not Old" is no "Old". */
const labelIn = (
	{ question, options }: Asked,
	{ answer, isOnly }: Answer,
): string => {
	const asked = compared(question);
	const lines = answer
		.split("\n")
		.map(compared)
		.filter((line) => line !== "" && line !== asked);
	const isGiven = (label: string): boolean => {
		const named = `${asked}: ${compared(label)}`;
		return isOnly
			? lines.length === 1 &&
					[compared(label), named].includes(String(lines[0]))
			: lines.includes(named);
	};
	const labels = (Array.isArray(options) ? options : [])
		.map((option) => String(Object(option).label ?? ""))
		.filter((label) => label !== "")
		.filter(isGiven);
	return labels.length === 1 ? String(labels[0]) : "other";
};

const recordOf = (asked: unknown, answer: Answer) => {
	const fields = Object(asked) as Asked;
	const { question, header } = fields;
	const text = typeof question === "string" ? question : "";
	return {
		header: typeof header === "string" ? header : null,
		question_sha256: createHash("sha256").update(text).digest("hex"),
		answer: labelIn(fields, answer),
	};
};

/** The answer to `asked` in the form that is kept. */
export const answerRecord = ({ asked, answer, now }: Given): Kept => {
	const questions = listOf(asked) ?? [{ question: asked }];
	const isOnly = questions.length === 1;
	return {
		at: new Date(now).toISOString(),
		questions: questions.map((question) =>
			recordOf(question, { answer, isOnly }),
		),
	};
};

/** Whether the human answer in `file` is as new as `kept`, such as one the developer gave
    in a window of the worktree since. */
const isNewer = (file: string, { at }: Kept): boolean => {
	const read = readLastAnswer(file);
	const last = "last" in read ? read.last : undefined;
	return last !== undefined && Date.parse(last.at) >= Date.parse(at);
};

/** Writes the answer that the session `id` got, through a temp file so that no reader sees
    half of it. */
export const keepAnswer = (
	{ gitDir, root }: Repo,
	id: string,
	kept: Kept,
): void => {
	const dir = join(gitDir, "odin");
	const file = join(dir, "last-answer.json");
	if (isNewer(file, kept)) return;
	const { at, questions } = kept;
	mkdirSync(dir, { recursive: true });
	const next = `${file}.${process.pid}.tmp`;
	try {
		const last = { at, session_id: id, worktree: root, questions };
		writeFileSync(next, JSON.stringify(last));
		renameSync(next, file);
	} finally {
		rmSync(next, { force: true });
	}
};
