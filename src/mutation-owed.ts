// mutation-owed.ts: what `odin next` tells of the mutation run before validation ends. The
// guides say that it runs on the final candidate, and that a run on an earlier one never
// counts for a later one; after a fix round nothing said that it was owed again.
//
// A production file that the feature changes (mutation-run.ts isMutable) is owed while no
// run judged it as it is at the head. The runs are those of `odin queue`
// (skills/_shared/suite-runs.mjs) on a commit of the feature: of `mutation.command`, or of
// a known mutation tool. A run whose words name files of the feature judged those alone, any
// other one all of them. One with uncommitted changes, or whose head moved, judged no
// commit; but `odin queue --mutation` refuses changed tracked files itself, so what its tool
// leaves behind does not count against it.
//
// It is a diagnostic and no gate: nothing waits for it, and a project with neither
// `mutation.command` nor such a run hears nothing. A run that failed did run, and is told as
// such, since mutants that survived and a tool that broke end alike.
//
// Importable: tellMutation.

import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import {
	readSuiteRuns,
	type SuiteRun,
	suiteRunsFile,
} from "../skills/_shared/suite-runs.mjs";
import { changedPaths } from "./git-rev.ts";
import { isMutable } from "./mutation-run.ts";
import type { NextReads } from "./next-read.ts";
import { type Step, short } from "./next-state.ts";
import type { RepoPath, Rev } from "./packet-types.ts";

/** The states in which no more fixes are due before validation ends. */
const LATE = new Set([
	"review-cap",
	"accept-before-validate",
	"validate-owed",
	"validation-failed",
	"pr-confirm",
]);

const TOOL =
	/(?:^|[\\/])(?:stryker|mutmut|cosmic-ray|cargo-mutants|infection|gremlins)(?:\.\w+)?$/;
const SCRIPT = /^(?:pnpm|npm|yarn|bun)(?: run)? [\w:-]*mutat/;

const isTool = (words: readonly string[]): boolean =>
	words.some((word) => TOOL.test(word)) ||
	SCRIPT.test(words.join(" ")) ||
	/^cargo mutants\b/.test(words.join(" "));

type Command = readonly string[] | null;

/** Whether `words` are those of `mutation.command`, up to its first place for the files. */
const isConfigured = (words: readonly string[], command: Command): boolean => {
	if (command === null) return false;
	const place = command.findIndex((word) => word.includes("{files"));
	const own = place === -1 ? command : command.slice(0, place);
	return own.every((word, i) => word === words[i]);
};

/** A mutation run on a commit, and the files changed from there to the head. */
type Ran = {
	readonly run: SuiteRun;
	readonly commit: Rev;
	readonly since: ReadonlySet<RepoPath>;
};

type Range = { readonly base: Rev; readonly head: Rev };

/** The mutation runs on a commit of the range, the newest first. */
const runsIn = (
	{ root, reaches }: NextReads,
	{ base, head }: Range,
	all: readonly SuiteRun[],
	command: Command,
): readonly Ran[] =>
	all.toReversed().flatMap((run) => {
		const commit = judgedBy(run, command);
		if (commit === null || reaches(commit, base)) return [];
		if (!reaches(commit, head)) return [];
		const since = changedPaths(root, { from: commit, to: head });
		return [{ run, commit, since: new Set(since) }];
	});

/** The commit that `run` judged mutants of, or null when it judged none (see the header). */
const judgedBy = (
	{ command: words, commit, commit_at_end: end, dirty }: SuiteRun,
	command: Command,
): Rev | null => {
	const isOwn = isConfigured(words, command);
	const isClean = !dirty && isTool(words);
	return (isOwn || isClean) && commit === end ? commit : null;
};

/** What is said of `last`, a run after which nothing is owed: only when it failed. */
const failedText = (last: Ran | undefined): string[] =>
	last === undefined || last.run.exit === 0
		? []
		: [
				`the last run, at ${short(last.commit)}, ended with exit ${last.run.exit}: mutants survived, or the tool broke and judged nothing; read its report`,
			];

/** Whether the run judged `file`, one of `files`, as it is at the head. */
const hasJudged =
	(files: readonly RepoPath[], file: RepoPath) =>
	({ run, since }: Ran): boolean => {
		const names = (path: RepoPath): boolean =>
			run.command.some((word) => word.split(/[,=]/).includes(path));
		return !since.has(file) && (names(file) || !files.some(names));
	};

/** What to run for the files `owed`: from the newest run that they all changed after, else
    from the base of the feature. */
const wayOf = (
	{ base }: Range,
	ran: readonly Ran[],
	owed: readonly RepoPath[],
	command: Command,
): string => {
	const [last] = ran;
	if (command === null && last !== undefined)
		return `the last run was odin queue -- ${shellLine(last.run.command)}; run it again so that it judges these files`;
	const from = ran.find(({ since }) => owed.every((file) => since.has(file)));
	return `odin queue --mutation ${from?.commit ?? base}`;
};

const linesFor = (r: NextReads, range: Range): string[] => {
	const { command } = loadOdinConfig(r.root).mutation;
	const { runs, broken } = readSuiteRuns(suiteRunsFile(r.commonDir));
	const ran = runsIn(r, range, runs, command);
	if (command === null && ran.length === 0) return [];
	const { base: from, head: to } = range;
	const files = changedPaths(r.root, { from, to }, "d").filter(isMutable);
	const owed = files.filter((file) => !ran.some(hasJudged(files, file)));
	const doubts = broken.map((why) => `a run may be missing: ${why}`);
	if (owed.length > 0)
		return [
			...doubts,
			`owed before validation ends for ${owed.join(", ")}, changed since the last run on it or never mutated: ${wayOf(range, ran, owed, command)}`,
		];
	return files.length === 0 ? doubts : [...doubts, ...failedText(ran[0])];
};

/** Whether a validation of `doc` passed on the work of `head`. */
const isValidated = (
	{ chainLook: { validations, workOf } }: NextReads,
	doc: string,
	head: Rev,
): boolean =>
	validations(doc).some(
		({ verdict, commit }) =>
			verdict === "pass" && !!commit && workOf(commit) === workOf(head),
	);

/** Tells, beside `step`, what the work base..head of `doc` owes in mutation runs. */
export const tellMutation = (
	r: NextReads,
	{ doc, ...range }: Range & { readonly doc: string },
	step: Step,
): void => {
	if (!LATE.has(step.state)) return;
	try {
		if (isValidated(r, doc, range.head)) return;
		for (const line of linesFor(r, range)) r.notes.add(`mutation: ${line}`);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		r.notes.add(`mutation: cannot tell what is owed: ${why}`);
	}
};
