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

/** The one label of `options` that `answer` names, else `other`. */
const labelIn = (options: unknown, answer: string): string => {
	const labels = (Array.isArray(options) ? options : [])
		.map((option) => Object(option).label)
		.filter((label) => typeof label === "string" && answer.includes(label));
	return labels.length === 1 ? String(labels[0]) : "other";
};

const recordOf = (asked: unknown, answer: string) => {
	const { question, header, options } = Object(asked) as Asked;
	const text = typeof question === "string" ? question : "";
	return {
		header: typeof header === "string" ? header : null,
		question_sha256: createHash("sha256").update(text).digest("hex"),
		answer: labelIn(options, answer),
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
		questions: questions.map((question) => recordOf(question, answer)),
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
