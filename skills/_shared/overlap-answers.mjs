// overlap-answers.mjs: the developer's newest answer to each overlap question of `odin run`
// (src/run-overlap.ts), whose header is its id, `<8 hex>.o`. A window keeps only its last
// answer, so the cycle hook (hooks/record-cycle-event.mjs) keeps these once more, one file
// per question: `<git-common-dir>/odin/overlap-answers/<id>.json`, `{ at, answer }`.
// Only `odin run --questions` reads them, to say that a question was answered. They start
// nothing and prove nothing: no approval, acceptance or start looks here. The id is made of
// the two worktrees, their features and the files, so when one of these changes the
// question is another one, with no answer.
//
// Importable: isOverlapId, keepOverlapAnswers, overlapAnswerAt.

import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

const OVERLAP_ID = /^[0-9a-f]{8}\.o$/;

/** Whether `text` is the id of an overlap question. */
export const isOverlapId = (text) =>
	typeof text === "string" && OVERLAP_ID.test(text);

const folderOf = (commonDir) => join(commonDir, "odin", "overlap-answers");

/** Keeps the answers in `questions` (as last-answer.json holds them) that are to overlap
    questions, given `at` (ISO). Each is written through a temp file, so a reader never
    sees half. Throws when one cannot be written. */
export const keepOverlapAnswers = (commonDir, { at, questions }) => {
	for (const { header, answer } of questions) {
		if (!isOverlapId(header) || answer === null) continue;
		const folder = folderOf(commonDir);
		const file = join(folder, `${header}.json`);
		const next = `${file}.${process.pid}.tmp`;
		mkdirSync(folder, { recursive: true });
		try {
			writeFileSync(next, JSON.stringify({ at, answer }));
			renameSync(next, file);
		} finally {
			rmSync(next, { force: true });
		}
	}
};

/** The label picked last for the overlap question `id`, or null when none was. Throws
    when what is kept cannot be read: that is never "no answer". */
export const overlapAnswerAt = (commonDir, id) => {
	const file = join(folderOf(commonDir), `${id}.json`);
	let answer;
	try {
		({ answer } = JSON.parse(readFileSync(file, "utf-8")));
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw new Error(`cannot read ${file}: ${error.message}`);
	}
	if (typeof answer === "string") return answer;
	throw new Error(`cannot read ${file}: it holds no answer`);
};
