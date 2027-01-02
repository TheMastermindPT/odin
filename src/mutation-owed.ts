// mutation-owed.ts: what `odin next` tells of the mutation run before validation ends. The
// guides say that it runs on the final candidate, and that a run counts for each production
// file that has not changed since; after a fix round nothing said which ones had.
//
// A production file that the feature changes (mutation-run.ts isMutable) is owed while no
// run judged it as it is at the head; one that only moved is as it was. The runs are those
// of `odin queue` (skills/_shared/suite-runs.mjs) on a commit of the feature: of
// `mutation.command`, of a known mutation tool, or of a package script with `mutat` or a
// tool in its name. Nothing is guessed:
//   - A run judged the files that its words name, from the folder it ran in. When they name
//     none (a whole run, a pattern, lines of a file, a script), only its report tells what
//     it judged: that is said, so that nobody makes a long run again for nothing.
//   - One with uncommitted changes, or whose head moved, judged no commit, and that is said.
//     But `odin queue --mutation` refuses changed tracked files itself, so what its tool
//     leaves behind does not count against it.
//   - One that failed did judge its files, and is told as such until they are judged again:
//     mutants that survived and a tool that broke end alike.
//   - Added tests can only kill more mutants. When a test file or its support lost or changed
//     lines since a run that counts, the run may be too kind: that is said, and owes nothing.
//     Lines only added to one (a hook, a mock) are not told from added tests.
//
// It is a diagnostic and no gate: nothing waits for it, and a project with neither
// `mutation.command` nor such a run hears nothing.
//
// Importable: tellMutation.

import { posix } from "node:path";
import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import { isTestTree } from "../skills/_shared/source-vocab.mjs";
import {
	readSuiteRuns,
	type SuiteRun,
	suiteRunsFile,
} from "../skills/_shared/suite-runs.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { isMutable } from "./mutation-run.ts";
import type { NextReads } from "./next-read.ts";
import { type Step, short } from "./next-state.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import { targetMergesIn } from "./target-merge.ts";

/** The states in which no more fixes are due before validation ends. */
const LATE = new Set(["accept-before-validate", "validate-owed", "pr-confirm"]);

/** The word after each tool's name that makes mutants run: `mutmut results` runs none. */
const VERBS = new Map([
	["stryker", "run"],
	["mutmut", "run"],
	["cosmic-ray", "exec"],
	["gremlins", "unleash"],
	["cargo", "mutants"],
]);
/** Those that need none, as the program itself. */
const ALONE = /^(?:\S*[\\/])?(?:infection|cargo-mutants)(?:\.\w+)?(?: |$)/;
/** A package script named for it, or for a tool. */
const SCRIPT =
	/^(?:pnpm|npm|yarn|bun)(?: run)? [\w:-]*(?:mutat|stryker|mutmut|infection)/;
const DRY = /^--(?:dry-?run(?:-?only)?|list)$/i;

const isTool = (words: readonly string[]): boolean => {
	if (words.some((word) => DRY.test(word))) return false;
	const isNamed = words.some((word, i) => {
		const verb = VERBS.get(posix.parse(word.replaceAll("\\", "/")).name);
		return verb !== undefined && verb === words[i + 1];
	});
	const line = words.join(" ");
	return isNamed || ALONE.test(line) || SCRIPT.test(line);
};

type Command = readonly string[] | null;

/** Whether `words` are those of `mutation.command`, up to its first place for the files. */
const isConfigured = (words: readonly string[], command: Command): boolean => {
	if (command === null) return false;
	const place = command.findIndex((word) => word.includes("{files"));
	const own = place === -1 ? command : command.slice(0, place);
	return own.every((word, i) => word === words[i]);
};

type Range = { readonly base: Rev; readonly head: Rev };

/** The files that `from`..`to` leaves with another content, and for one that only moved its
    name before. */
const changesIn = (root: AbsPath, from: Rev, to: Rev) => {
	const args = ["diff", "--name-status", "-z", "--find-renames=100%"];
	const run = runGit(root, [...args, from, to, "--"]);
	if (!run.ok)
		throw new Error(`cannot list the changed files: ${gitProblem(run)}`);
	const changed = new Set<RepoPath>();
	const before = new Map<RepoPath, RepoPath>();
	const fields = nulFields(run.stdout).values();
	for (const how of fields) {
		const path = fields.next().value ?? "";
		if (how.startsWith("R")) before.set(fields.next().value ?? "", path);
		else if (how !== "D") changed.add(path);
	}
	return { changed, before };
};

/** The test files and their support that lost or changed lines from `from` to `to`. */
const testsRewritten = (root: AbsPath, from: Rev, to: Rev): RepoPath[] => {
	const but = ["--find-renames=100%", "--diff-filter=ar"];
	const run = runGit(root, ["diff", "--numstat", "-z", ...but, from, to, "--"]);
	if (!run.ok)
		throw new Error(`cannot list the changed tests: ${gitProblem(run)}`);
	return nulFields(run.stdout).flatMap((row) => {
		const [, lost, ...name] = row.split("\t");
		const path = name.join("\t");
		return lost !== "0" && isTestTree(path) ? [path] : [];
	});
};

/** A mutation run on a commit of the feature, what changed from there to the head, and why
    it judged no commit; null when it did. */
type Ran = {
	readonly run: SuiteRun;
	readonly commit: Rev;
	readonly since: ReturnType<typeof changesIn>;
	readonly left: string | null;
};

const leftWhy = (run: SuiteRun, isOwn: boolean): string | null => {
	if (run.commit !== run.commit_at_end) return "HEAD moved while it ran";
	return run.dirty && !isOwn ? "the work tree had uncommitted changes" : null;
};

/** The mutation runs on a commit of the range, the newest first. */
const runsIn = (
	{ root, reaches }: NextReads,
	{ base, head }: Range,
	all: readonly SuiteRun[],
	command: Command,
): readonly Ran[] =>
	all.toReversed().flatMap((run) => {
		const { commit, command: words } = run;
		const isOwn = isConfigured(words, command);
		const isMutation = isOwn || isTool(words);
		if (commit === null || !isMutation) return [];
		const isOfFeature = !reaches(commit, base) && reaches(commit, head);
		if (!isOfFeature) return [];
		const since = changesIn(root, commit, head);
		return [{ run, commit, since, left: leftWhy(run, isOwn) }];
	});

/** The files among `files` that the words of the run name, each by its name then. */
const namedBy = (
	{ run: { command, cwd, worktree }, since }: Ran,
	files: readonly RepoPath[],
): ReadonlySet<RepoPath> => {
	const from = posix.relative(worktree, cwd);
	const words = command.flatMap((word) => word.split(/[,=]/));
	const named = new Set(words.map((word) => posix.join(from, word)));
	return new Set(
		files.filter((file) => named.has(since.before.get(file) ?? file)),
	);
};

/** What the runs, newest first, say of `file`: the one that judged it, or the one whose
    words do not say whether it did, or the one that did not count. */
const verdictOn = (
	ran: readonly Ran[],
	files: readonly RepoPath[],
	file: RepoPath,
) => {
	const asNow = ran.filter(({ since }) => !since.changed.has(file));
	const counted = asNow.filter(({ left }) => left === null);
	return {
		file,
		judged: counted.find((one) => namedBy(one, files).has(file)),
		unclear: counted.find((one) => namedBy(one, files).size === 0),
		left: asNow.find(({ left }) => left !== null),
	};
};

type Verdict = ReturnType<typeof verdictOn>;

/** What to run for the files `owed`: from the newest run that they all changed after, else
    from the base of the feature, as after a merge of the target, whose files are no part of
    it. */
const wayOf = (
	root: AbsPath,
	{ base, head }: Range,
	ran: readonly Ran[],
	{ owed, command }: { owed: readonly Verdict[]; command: Command },
): string => {
	const [last] = ran;
	if (command === null && last !== undefined)
		return `the last run was odin queue -- ${shellLine(last.run.command)}; run that tool on these files`;
	const from = ran.find(({ since }) =>
		owed.every(({ file }) => since.changed.has(file)),
	)?.commit;
	const isApart =
		from === undefined ||
		targetMergesIn(root, { base: from, tip: head }).length > 0;
	return `odin queue --mutation ${isApart ? base : from}`;
};

const filesOf = (all: readonly Verdict[]): string =>
	all.map(({ file }) => file).join(", ");

/** One line for each run that `pick` gives for some of the verdicts, by `say`. */
const byRun = (
	all: readonly Verdict[],
	pick: (one: Verdict) => Ran | undefined,
	say: (run: Ran, files: string) => string | null,
): string[] =>
	[...Map.groupBy(all, pick)].flatMap(([run, some]) =>
		run === undefined ? [] : (say(run, filesOf(some)) ?? []),
	);

/** What to look at when tests were rewritten since the run at `commit`; null when none were. */
const tooKind = (root: AbsPath, commit: Rev, head: Rev): string | null => {
	const [first, ...more] = testsRewritten(root, commit, head);
	if (first === undefined) return null;
	const others = more.length === 0 ? "" : ` and ${more.length} more`;
	return `the run at ${short(commit)} counts, but may now be too kind: ${first}${others} changed since by more than added lines, so look at that change`;
};

const linesFor = (r: NextReads, range: Range): string[] => {
	const { command } = loadOdinConfig(r.root).mutation;
	const { runs, broken } = readSuiteRuns(suiteRunsFile(r.commonDir));
	const ran = runsIn(r, range, runs, command);
	if (command === null && ran.length === 0) return [];
	const { changed } = changesIn(r.root, range.base, range.head);
	const files = [...changed].filter(isMutable);
	const all = files.map((file) => verdictOn(ran, files, file));
	const open = all.filter(({ judged }) => judged === undefined);
	const owed = open.filter(({ unclear }) => unclear === undefined);
	const left = owed.find((one) => one.left !== undefined)?.left;
	const first =
		left === undefined
			? ""
			: `the run at ${short(left.commit)} did not count, since ${left.left}, so settle that first; `;
	return [
		...broken.map((why) => `a run may be missing: ${why}`),
		...byRun(
			all,
			({ judged }) => (judged?.run.exit === 0 ? undefined : judged),
			({ commit, run }, names) =>
				`the run at ${short(commit)} on ${names} ended with exit ${run.exit}: mutants survived, or the tool broke and judged nothing; read its report`,
		),
		...byRun(
			all,
			({ judged }) => judged,
			({ commit }) => tooKind(r.root, commit, range.head),
		),
		...byRun(
			open,
			({ unclear }) => unclear,
			({ commit, run }, names) =>
				`cannot tell whether the run at ${short(commit)} judged ${names} whole, since its words do not say so: read its report before any other run (${shellLine(run.command)})`,
		),
		...(owed.length === 0
			? []
			: [
					`owed before validation ends for ${filesOf(owed)}, no run on record judged them as they are now: ${first}${wayOf(r.root, range, ran, { owed, command })}`,
				]),
	];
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
