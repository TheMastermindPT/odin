// run-answer.ts: keeps the developer's answer to a session of `odin run` (run.ts) as the
// latest human answer of the worktree, `<git-dir>/odin/last-answer.json`, in the shape the
// cycle hook writes (hooks/record-cycle-event.mjs) and approval.mjs reads. Those sessions
// have no AskUserQuestion, so the hook never sees their answers, and an approval or a
// decision recorded there would have no human answer behind it. Like the hook it keeps the
// label that was picked, or `other`: never the question's text or the answer's.
//
// Importable: keepAnswer.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listOf } from "./run-question.ts";
import type { Repo } from "./status-git.ts";

type Given = {
	/** The session that asked, what it asked, and the answer. */
	readonly id: string;
	readonly asked: string;
	readonly answer: string;
	/** When it was answered (ms). */
	readonly now: number;
};

type Asked = { readonly [field: string]: unknown };

type Answer = { readonly answer: string; readonly isOnly: boolean };

/** The label of `options` that a line of `answer` gives after the question's text, or that
    is all of the answer to the only question; else `other`. A label beside other words is
    none: "not Old" is no "Old". */
const labelIn = (
	{ question, options }: Asked,
	{ answer, isOnly }: Answer,
): string => {
	const lines = answer
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && line !== question);
	const isGiven = (label: string): boolean =>
		isOnly
			? lines.length === 1 &&
				[label, `${question}: ${label}`].includes(String(lines[0]))
			: lines.includes(`${question}: ${label}`);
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

/** Writes the answer, through a temp file so that no reader sees half of it. */
export const keepAnswer = (
	{ gitDir, root }: Repo,
	{ id, asked, answer, now }: Given,
): void => {
	const dir = join(gitDir, "odin");
	const questions = listOf(asked) ?? [{ question: asked }];
	const last = {
		at: new Date(now).toISOString(),
		session_id: id,
		worktree: root,
		questions: questions.map((question) =>
			recordOf(question, { answer, isOnly: questions.length === 1 }),
		),
	};
	mkdirSync(dir, { recursive: true });
	const next = join(dir, `last-answer.json.${process.pid}.tmp`);
	try {
		writeFileSync(next, JSON.stringify(last));
		renameSync(next, join(dir, "last-answer.json"));
	} finally {
		rmSync(next, { force: true });
	}
};
