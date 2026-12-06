// lesson-file.ts: the strict reader of one Defect Memory lesson, `.odin/lessons/<id>.md`
// (Graduate-to-Rule S2, D1, D6). A lesson is a provisional, expiring note a recurring
// review finding becomes when no mechanical rule fits. Its frontmatter is read by the
// strict core of frontmatter.mjs, then checked here; the body after it is free text.
// Each problem throws an Error whose message starts with the file's path:
//   - a field outside FIELDS, or a missing one (`graduated_to` aside);
//   - `id` not a ratchet-style short name, or not the file's own name;
//   - `rule` or `why` not one non-empty line;
//   - `folder` not `.` or a folder path from the repository root (no `..`, no `.`
//     part, no absolute path);
//   - `source` not a commit SHA or a finding fingerprint in hex (the rule files' rule);
//   - `created` or `expires` not a real date, `expires` before `created`, or more than
//     MAX_DAYS after it (D6);
//   - `status` not active, expired or graduated;
//   - `graduated_to` missing or not a ratchet id on a graduated lesson, or present on
//     any other.
// The one-line, date and source checks are header-fields.mjs's, shared with rule files.
//
// Importable: parseLessonFile, isExpired, guidanceNoteMarker, LESSON_STATUSES, Lesson.

import { parseFrontmatterStrict } from "../skills/_shared/frontmatter.mjs";
import { isDate, isLine, isSource } from "../skills/_shared/header-fields.mjs";
import { isFolder, isRatchetId } from "../skills/_shared/odin-config.mjs";

export const LESSON_STATUSES = ["active", "expired", "graduated"] as const;
type LessonStatus = (typeof LESSON_STATUSES)[number];

/** A date written YYYY-MM-DD. */
type IsoDate = string;
/** A `/`-separated path from the repository root. */
type RepoPath = string;
/** A lesson id: a ratchet-style short name. */
type LessonId = string;
/** The text of a lesson file. */
type LessonText = string;
/** What is wrong, without the file path. */
type Problem = string;

/** One lesson, checked. */
export type Lesson = {
	readonly id: LessonId;
	readonly rule: string;
	/** `.` for the root, else a folder path from the repository root. */
	readonly folder: string;
	readonly why: string;
	readonly source: string;
	readonly created: IsoDate;
	readonly expires: IsoDate;
	readonly status: LessonStatus;
	/** The rule ratchet id a graduated lesson became; null on any other. */
	readonly graduated_to: string | null;
};

/** The longest a lesson may live, in days after `created` (D6). */
const MAX_DAYS = 365;
const DAY_MS = 86_400_000;

const SHORT_NAME =
	"(letters, digits, ., _ and -, at most 64, starting with a letter or digit)";

/** A problem in one lesson file; the caller prefixes its path. */
class LessonProblem extends Error {}

function fail(problem: Problem): never {
	throw new LessonProblem(problem);
}

/** True for `.` or a folder path from the root with no `.` part. */
const isLessonFolder = (value: unknown): boolean =>
	isFolder(value) && (value === "." || !value.split("/").includes("."));

const isStatus = (value: unknown): boolean =>
	LESSON_STATUSES.includes(value as LessonStatus);

/** Each required field, in the order it is checked: its test and what it must be. */
const FIELDS: readonly (readonly [string, (v: unknown) => boolean, string])[] =
	[
		["id", isRatchetId, `must be a short name ${SHORT_NAME}`],
		["rule", isLine, "must be one non-empty line"],
		[
			"folder",
			isLessonFolder,
			'must be "." or a folder path from the repository root (no .., no . part, no absolute path)',
		],
		["why", isLine, "must be one non-empty line"],
		[
			"source",
			isSource,
			"must be a commit SHA or a finding fingerprint (fp), in hex",
		],
		["created", isDate, "must be a date (YYYY-MM-DD)"],
		["expires", isDate, "must be a date (YYYY-MM-DD)"],
		["status", isStatus, `must be one of ${LESSON_STATUSES.join(", ")}`],
	];
const GRADUATED_TO = "graduated_to";
const KNOWN = [...FIELDS.map(([key]) => key), GRADUATED_TO];

type Fields = { readonly [field: string]: string };

const checkFields = (fm: Fields): void => {
	const extra = Object.keys(fm).find((key) => !KNOWN.includes(key));
	if (extra !== undefined) fail(`unknown field ${JSON.stringify(extra)}`);
	const missing = FIELDS.find(([key]) => !Object.hasOwn(fm, key));
	if (missing !== undefined) fail(`missing field ${missing[0]}`);
	for (const [key, ok, needs] of FIELDS)
		if (!ok(fm[key])) fail(`${key} ${needs}`);
};

const daysBetween = (from: IsoDate, to: IsoDate): number =>
	(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;

const checkDates = ({ created, expires }: Fields): void => {
	const days = daysBetween(created as IsoDate, expires as IsoDate);
	if (days < 0) fail(`expires ${expires} is before created ${created}`);
	if (days > MAX_DAYS)
		fail(
			`expires ${expires} is more than ${MAX_DAYS} days after created ${created}`,
		);
};

/** The checked `graduated_to`: a ratchet id on a graduated lesson, else null. */
const graduatedTo = (fm: Fields): string | null => {
	const value = fm[GRADUATED_TO];
	if (fm.status !== "graduated") {
		if (value !== undefined)
			fail(`${GRADUATED_TO} is only for a graduated lesson`);
		return null;
	}
	if (value === undefined)
		fail(
			`${GRADUATED_TO} must name the rule ratchet id a graduated lesson became`,
		);
	if (!isRatchetId(value))
		fail(`${GRADUATED_TO} must be a ratchet id ${SHORT_NAME}`);
	return value;
};

/** The file name `<id>.md` of the `/`-separated `path`. */
const fileName = (path: RepoPath): string => path.split("/").at(-1) ?? path;

const lessonOf = (text: LessonText, path: RepoPath): Lesson => {
	const { fm } = parseFrontmatterStrict(text);
	checkFields(fm);
	if (`${fm.id}.md` !== fileName(path))
		fail(
			`id ${JSON.stringify(fm.id)} does not match the file name ${fileName(path)}`,
		);
	checkDates(fm);
	return {
		id: fm.id as string,
		rule: fm.rule as string,
		folder: fm.folder as string,
		why: fm.why as string,
		source: fm.source as string,
		created: fm.created as IsoDate,
		expires: fm.expires as IsoDate,
		status: fm.status as LessonStatus,
		graduated_to: graduatedTo(fm),
	};
};

/** The lesson `text` at the repo-relative `path`; throws an Error naming the path and
    the first problem. */
export const parseLessonFile = (text: LessonText, path: RepoPath): Lesson => {
	try {
		return lessonOf(text, path);
	} catch (error) {
		if (error instanceof Error) throw new Error(`${path}: ${error.message}`);
		throw error;
	}
};

/** True when `lesson` is active and `today` is past its `expires` day. A graduated or
    an expired lesson never is. */
export const isExpired = (lesson: Lesson, today: IsoDate): boolean =>
	lesson.status === "active" && today > lesson.expires;

/** The marker that ties a lesson to its note in the guidance file (R5). */
export const guidanceNoteMarker = (id: LessonId): string =>
	`<!-- odin-lesson: ${id} -->`;
