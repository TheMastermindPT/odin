// lesson-read.ts: every Defect Memory lesson in the working tree's `.odin/lessons/`
// (Graduate-to-Rule S2), each read strictly by lesson-file.ts, sorted by id.
//   - No `.odin/lessons/` is no lesson at all.
//   - A link on the way to the folder or to a lesson file is refused (link-check.mjs);
//     so is a `.odin/lessons` that is no folder, and a lesson that cannot be read.
//   - An entry that is no `<id>.md` file is no lesson: it is a `skipped:` note, never
//     read as one and never silent.
//   - Two ids that differ only in case are refused: a case-insensitive file system
//     cannot hold both files.
// Every refusal throws an Error naming the path, which the command reports as broken.
//
// Importable: readLessons, checkUniqueIds, LESSONS_DIR.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { refuseLinks } from "../skills/_shared/link-check.mjs";
import { type Lesson, parseLessonFile } from "./lesson-file.ts";

export const LESSONS_DIR = ".odin/lessons";

/** The repository root in the working tree. */
type Root = string;
/** A `/`-separated path from the repository root. */
type RepoPath = string;
type LessonId = string;

export type LessonsRead = {
	readonly lessons: readonly Lesson[];
	readonly notes: readonly string[];
};

const LESSON_FILE = /\.md$/;

/** Throws when two of `ids` differ only in case. */
export const checkUniqueIds = (ids: readonly LessonId[]): void => {
	const seen = new Map<string, LessonId>();
	for (const id of ids) {
		const other = seen.get(id.toLowerCase());
		if (other !== undefined)
			throw new Error(
				`${LESSONS_DIR}: lesson ids ${other} and ${id} differ only in case`,
			);
		seen.set(id.toLowerCase(), id);
	}
};

/** The entry names of the lessons folder, or null when there is none. */
const entriesOf = (root: Root): string[] | null => {
	refuseLinks(root, LESSONS_DIR);
	const dir = join(root, ...LESSONS_DIR.split("/"));
	const stat = statSync(dir, { throwIfNoEntry: false });
	if (stat === undefined) return null;
	if (!stat.isDirectory()) throw new Error(`${LESSONS_DIR} is not a folder`);
	return readdirSync(dir).sort();
};

const readLesson = (root: Root, path: RepoPath): Lesson => {
	refuseLinks(root, path);
	let text: string;
	try {
		text = readFileSync(join(root, ...path.split("/")), "utf-8");
	} catch (error) {
		throw new Error(
			`${path}: cannot be read (${(error as NodeJS.ErrnoException).code ?? error})`,
		);
	}
	return parseLessonFile(text, path);
};

/** Every lesson under `root`'s `.odin/lessons/`, sorted by id, and the skipped notes. */
export const readLessons = (root: Root): LessonsRead => {
	const names = entriesOf(root) ?? [];
	const lessons: Lesson[] = [];
	const notes: string[] = [];
	for (const name of names) {
		const path = `${LESSONS_DIR}/${name}`;
		if (LESSON_FILE.test(name)) lessons.push(readLesson(root, path));
		else notes.push(`skipped: ${path} is not a <id>.md lesson file`);
	}
	checkUniqueIds(lessons.map((lesson) => lesson.id));
	lessons.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return { lessons, notes };
};
