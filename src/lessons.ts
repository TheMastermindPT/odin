// lessons.ts: `odin lessons check | list`, the Defect Memory (Graduate-to-Rule S2, D2,
// R5), a judging command over the working tree's `.odin/lessons/<id>.md` (lesson-read.ts,
// lesson-file.ts). A lesson is a provisional, expiring note a recurring review finding
// becomes when no mechanical rule fits; its note lives in its folder's guidance file
// (lesson-guidance.ts). The Tech Lead's verdicts, first match wins:
//
// check
//   broken, exit 2             a malformed, unreadable or linked lesson; a link on the
//                              way to a guidance file that dangles, loops or leaves the
//                              repository (one inside it is followed); a bad
//                              `.odin/config.json`; a bad graduated_to (lesson-file.ts)
//   changes-required, exit 1   an active lesson past its expires day; an active lesson
//                              whose guidance file has no `<!-- odin-lesson: <id> -->`
//                              marker inside a closed `<important if>` block, or is not
//                              there; a graduated lesson whose graduated_to names no
//                              configured rule ratchet
//   uncertain, exit 0          a subfolder guidance file of an active lesson over
//                              GUIDANCE_BUDGET non-conditional lines (the root guide is
//                              exempt but still needs its note)
//   acceptable, exit 0         everything clean, no lessons at all included
// A `status: expired` lesson is read and checked like any other, but never fails expiry
// and needs no note; a graduated one never expires by date. "Today" is the UTC date of
// the injected wall clock (makeLessonsCommand; Date.now in the CLI).
//
// list
//   acceptable, exit 0         every lesson parses (none included); the config is never
//                              read, so a graduated_to the config no longer knows is
//                              still listed
//   broken, exit 2             any lesson or the folder fails to read (as check)

import { guidanceFileOf } from "../skills/_shared/guidance-paths.mjs";
import {
	loadOdinConfig,
	type OdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitTop } from "./git.ts";
import {
	guidanceNoteMarker,
	isExpired,
	LESSON_STATUSES,
	type Lesson,
} from "./lesson-file.ts";
import {
	GUIDANCE_BUDGET,
	type GuidanceScan,
	readGuidance,
	scanGuidance,
} from "./lesson-guidance.ts";
import { LESSONS_DIR, readLessons } from "./lesson-read.ts";

const USAGE = "odin lessons check | odin lessons list";
const SUBCOMMANDS = ["check", "list"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

/** The repository root in the working tree. */
type Root = string;
/** A `/`-separated path from the repository root. */
type RepoPath = string;
type Problem = string;

const parse = (args: readonly string[]): Subcommand => {
	const { positionals } = parseCall(args, {});
	requirePositionals(positionals, 1, "subcommand (check or list)");
	const sub = positionals[0] as Subcommand;
	if (!SUBCOMMANDS.includes(sub))
		throw new UsageError(`unknown subcommand: ${sub} (check or list)`);
	return sub;
};

// ---- the data schema ------------------------------------------------------------

const nullableString = schema.oneOf(schema.string(), schema.null());

const LIST_ROW = schema.object({
	id: schema.string(),
	rule: schema.string(),
	folder: schema.string(),
	why: schema.string(),
	source: schema.string(),
	created: schema.string(),
	expires: schema.string(),
	status: schema.oneOfValues(LESSON_STATUSES),
	graduated_to: nullableString,
});

const CHECK_ROW = schema.object({
	id: schema.string(),
	status: schema.oneOfValues(LESSON_STATUSES),
	folder: schema.string(),
	expires: schema.string(),
	guidance: nullableString,
	problems: schema.array(schema.string()),
});

const GUIDANCE_ROW = schema.object({
	path: schema.string(),
	lines: schema.integer(),
	over_budget: schema.boolean(),
});

const DATA_SCHEMA = schema.oneOf(
	schema.object({ lessons: schema.array(LIST_ROW) }),
	schema.object({
		lessons: schema.array(CHECK_ROW),
		guidance: schema.array(GUIDANCE_ROW),
	}),
);

// ---- list -------------------------------------------------------------------------

const list = (root: Root): CommandResult => {
	const { lessons, notes } = readLessons(root);
	return {
		status: "ok",
		exitCode: 0,
		verdict: "acceptable",
		summary:
			lessons.length === 0
				? `lessons: none under ${LESSONS_DIR}/`
				: `lessons: ${lessons.length} listed`,
		data: { lessons },
		diagnostics: [...notes],
	};
};

// ---- check ------------------------------------------------------------------------

type CheckRow = {
	readonly id: string;
	readonly status: Lesson["status"];
	readonly folder: string;
	readonly expires: string;
	readonly guidance: RepoPath | null;
	readonly problems: readonly Problem[];
};

type GuidanceRow = {
	readonly path: RepoPath;
	readonly lines: number;
	readonly over_budget: boolean;
};

/** Reads each guidance file once: its scan, or null when it is not there. */
const guidanceReader = (root: Root) => {
	const seen = new Map<RepoPath, GuidanceScan | null>();
	return (path: RepoPath): GuidanceScan | null => {
		if (!seen.has(path)) {
			const text = readGuidance(root, path);
			seen.set(path, text === null ? null : scanGuidance(text));
		}
		return seen.get(path) ?? null;
	};
};

type Reader = ReturnType<typeof guidanceReader>;

/** What is wrong with an active lesson's note in `path`. */
const noteProblems = (lesson: Lesson, path: RepoPath, read: Reader) => {
	const scan = read(path);
	if (scan === null) return [`no guidance file ${path} for its note`];
	if (scan.notes.has(lesson.id)) return [];
	return [
		`no ${guidanceNoteMarker(lesson.id)} note inside a closed <important if> block in ${path}`,
	];
};

const activeProblems = (
	lesson: Lesson,
	path: RepoPath,
	today: string,
	read: Reader,
): Problem[] => [
	...(isExpired(lesson, today) ? [`expired on ${lesson.expires}`] : []),
	...noteProblems(lesson, path, read),
];

const graduatedProblems = (
	lesson: Lesson,
	ruleIds: ReadonlySet<string>,
): Problem[] =>
	ruleIds.has(lesson.graduated_to ?? "")
		? []
		: [`graduated_to ${lesson.graduated_to} names no configured rule ratchet`];

/** The configured rule ratchet ids (entries with a `rule` file). */
const ruleIdsOf = (config: OdinConfig): ReadonlySet<string> =>
	new Set(
		config.ratchets.filter((entry) => "rule" in entry).map((entry) => entry.id),
	);

type CheckInputs = {
	readonly config: OdinConfig;
	readonly ruleIds: ReadonlySet<string>;
	readonly today: string;
	readonly read: Reader;
};

const checkRow = (lesson: Lesson, inputs: CheckInputs): CheckRow => {
	const active = lesson.status === "active";
	const guidance = active
		? guidanceFileOf(lesson.folder, inputs.config.guidance.mode)
		: null;
	const problems =
		guidance !== null
			? activeProblems(lesson, guidance, inputs.today, inputs.read)
			: lesson.status === "graduated"
				? graduatedProblems(lesson, inputs.ruleIds)
				: [];
	const { id, status, folder, expires } = lesson;
	return { id, status, folder, expires, guidance, problems };
};

/** The budget rows of the subfolder guidance files active lessons touch that exist. */
const budgetRows = (rows: readonly CheckRow[], read: Reader): GuidanceRow[] => {
	const paths = new Set(
		rows
			.filter((row) => row.guidance !== null && row.folder !== ".")
			.map((row) => row.guidance as RepoPath),
	);
	return [...paths].flatMap((path) => {
		const scan = read(path);
		if (scan === null) return [];
		const over_budget = scan.lines > GUIDANCE_BUDGET;
		return [{ path, lines: scan.lines, over_budget }];
	});
};

const lessonNotes = (rows: readonly CheckRow[]): string[] =>
	rows.flatMap((row) =>
		row.problems.map((problem) => `lesson ${row.id}: ${problem}`),
	);

const budgetNotes = (guidance: readonly GuidanceRow[]): string[] =>
	guidance
		.filter((row) => row.over_budget)
		.map(
			(row) =>
				`guidance over budget: ${row.path} has ${row.lines} non-conditional lines (limit ${GUIDANCE_BUDGET})`,
		);

type Judged = Pick<
	Extract<CommandResult, { status: "ok" }>,
	"exitCode" | "verdict" | "summary"
>;

const judge = (
	rows: readonly CheckRow[],
	guidance: readonly GuidanceRow[],
): Judged => {
	const flagged = rows.filter((row) => row.problems.length > 0);
	const first = flagged[0];
	if (first !== undefined)
		return {
			exitCode: 1,
			verdict: "changes-required",
			summary: `lessons: ${flagged.length} of ${rows.length} need attention: ${first.id}: ${first.problems[0]}`,
		};
	const over = guidance.filter((row) => row.over_budget).length;
	if (over > 0)
		return {
			exitCode: 0,
			verdict: "uncertain",
			summary: `lessons: ${rows.length} checked; ${over} guidance file(s) over the ${GUIDANCE_BUDGET}-line budget`,
		};
	return {
		exitCode: 0,
		verdict: "acceptable",
		summary:
			rows.length === 0
				? `lessons: none under ${LESSONS_DIR}/`
				: `lessons: ${rows.length} checked, none needs attention`,
	};
};

/** The UTC date of the millisecond time `ms`, YYYY-MM-DD. */
const utcDateOf = (ms: number): string =>
	new Date(ms).toISOString().slice(0, 10);

const check = (root: Root, today: string): CommandResult => {
	const config = loadOdinConfig(root);
	const { lessons, notes } = readLessons(root);
	const read = guidanceReader(root);
	const inputs = {
		config,
		ruleIds: ruleIdsOf(config),
		today,
		read,
	};
	const rows = lessons.map((lesson) => checkRow(lesson, inputs));
	const guidance = budgetRows(rows, read);
	return {
		status: "ok",
		...judge(rows, guidance),
		data: { lessons: rows, guidance },
		diagnostics: [...lessonNotes(rows), ...budgetNotes(guidance), ...notes],
	};
};

const run = (
	args: readonly string[],
	cwd: string,
	now: () => number,
): CommandResult => {
	const sub = parse(args);
	const root = gitTop(cwd);
	return sub === "check" ? check(root, utcDateOf(now())) : list(root);
};

/** The lessons command reading "today" from the wall clock `now` (ms; tests inject
    one). */
export const makeLessonsCommand = (now: () => number): Command => ({
	name: "lessons",
	summary:
		"Check the Defect Memory lessons under .odin/lessons/ (expiry, each active lesson's <important if> note in its guidance file, the guidance line budget, graduated rule ids), or list them.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd, now),
});

export const lessonsCommand: Command = makeLessonsCommand(Date.now);
