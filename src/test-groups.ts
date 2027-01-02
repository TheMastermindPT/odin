// test-groups.ts: what `odin suite-proof` adds for a project that lists its groups of tests
// in `test_groups` (.odin/config.json): which of them still hold at a commit, and which
// changed production files of the branch no group covers. Odin cannot guess which tests
// depend on which files, so the project says it. The lines inform only: no exit code, gate
// or other command reads them, since the list may have gaps; the full suite still decides.
//
// A group is judged by the runs of exactly its command from its folder that `odin queue`
// recorded (skills/_shared/suite-runs.mjs), on a clean tree, in any worktree. The newest run
// that saw the group's files as they are at the judged commit decides, and the contents are
// compared, not the history: a run on a commit that was amended since still counts when
// nothing the group covers differs, and one of another branch says nothing of other code.
//   holds        that run passed
//   owed         it failed, or the files differ from those of every run, or there is none
//   cannot tell  git cannot compare a run's commit. Older runs are not looked at then: the
//                one nobody can read may be the one that failed
// A command that needs a shell is never recorded, since `odin queue` refuses it: owed.
//
// Besides `paths`, each group counts what may change any test: dependency files, tool
// settings, and test support that no group names. A rename counts as both of its names.
//
// Git is asked once for each commit of a run, the newest MOST_COMMITS of a group at most,
// and for the base of the branch; never when no group is listed.
//
// Importable: groupLines.

import { posix } from "node:path";
import { matchesGlob, type TestGroup } from "../skills/_shared/odin-config.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import {
	isInstallInput,
	isTest,
	isTestTree,
	isToolConfig,
} from "../skills/_shared/source-vocab.mjs";
import {
	isSuiteCommand,
	type SuiteRun,
} from "../skills/_shared/suite-runs.mjs";
import { integrationBase } from "./call-context.ts";
import { changedPaths } from "./git-rev.ts";
import { isMutable } from "./mutation-run.ts";

const MOST_COMMITS = 10;
const SHOWN_FILES = 5;

type Groups = readonly TestGroup[];
type Runs = readonly SuiteRun[];
/** The files that differ between a commit and the judged one; throws when git fails. */
type Changed = (from: string) => readonly string[];

const isIn = (groups: Groups, path: string): boolean =>
	groups.some(({ paths }) => paths.some((glob) => matchesGlob(glob, path)));

/** Settings of the tools that run tests, beside those isToolConfig knows. */
const SETTINGS = /(?:^|\/)(?:[jt]sconfig[^/]*\.json|pytest\.ini|tox\.ini)$/;

/** True for a file that may change the tests of every group. */
const isForAll = (groups: Groups, path: string): boolean =>
	isInstallInput(path) ||
	isToolConfig(path) ||
	SETTINGS.test(path) ||
	(isTestTree(path) && !isTest(path) && !isIn(groups, path));

/** The commit that `run` judged, or null: its tree was not clean, or HEAD moved. */
const judgedBy = ({ commit, commit_at_end, dirty }: SuiteRun) =>
	dirty || commit !== commit_at_end ? null : commit;

/** The exit code of the newest run of `group` on each commit, the newest commit first. */
const endsOf = ({ command, root }: TestGroup, runs: Runs) => {
	const own = runs.filter(
		(run) =>
			isSuiteCommand(run.command, command) &&
			run.cwd === posix.join(run.worktree, root),
	);
	const ends = new Map<string, number>();
	for (const run of own.toReversed()) {
		const commit = judgedBy(run);
		if (commit !== null && !ends.has(commit)) ends.set(commit, run.exit);
	}
	return [...ends].slice(0, MOST_COMMITS);
};

const endText = (exit: number, commit: string): string =>
	`${exit === 0 ? "passed" : `failed with exit ${exit}`} on ${commit}`;

/** What `runs` say of `group`, whose files `changed` lists (see the header). */
const judge = (group: TestGroup, runs: Runs, changed: Changed): string => {
	let newest: string | undefined;
	for (const [commit, exit] of endsOf(group, runs)) {
		const end = endText(exit, commit);
		const files = changed(commit);
		if (files.length === 0 && exit === 0)
			return `holds: ${end}, and no file it depends on differs from there`;
		if (files.length === 0) return `owed: ${end}`;
		newest ??= `owed: ${files[0]} changed since it ${end} (${files.length} such file(s))`;
	}
	return newest ?? "owed: no run of it from a clean work tree is recorded";
};

/** What runs `group` from the top folder, as the end of its line. */
const howToRun = ({ command, root }: TestGroup): string => {
	const queued = `odin queue -- ${shellLine(command)}`;
	return `; to run it: ${root === "." ? queued : `(${shellLine(["cd", root])} && ${queued})`}`;
};

/** `say()`, or that it cannot be told and why. */
const orCannotTell = (say: () => string): string => {
	try {
		return say();
	} catch (error) {
		return `cannot tell: ${error instanceof Error ? error.message : String(error)}`;
	}
};

/** The lines on `groups` at `commit` of the repository at `root`, from its recorded runs;
    none without a group. */
export const groupLines = (
	groups: Groups,
	runs: Runs,
	{ root, commit }: { readonly root: string; readonly commit: string },
): string[] => {
	if (groups.length === 0) return [];
	const asked = new Map<string, string[]>();
	const changed = (from: string): string[] => {
		const files = asked.get(from) ?? changedPaths(root, { from, to: commit });
		asked.set(from, files);
		return files;
	};
	const lineOf = (group: TestGroup): string => {
		const isOwn = (path: string) =>
			isIn([group], path) || isForAll(groups, path);
		const said = orCannotTell(() =>
			judge(group, runs, (from) => changed(from).filter(isOwn)),
		);
		const end = said.startsWith("holds") ? "" : howToRun(group);
		return `test group ${JSON.stringify(group.name)}: ${said}${end}`;
	};
	const uncovered = orCannotTell(() => {
		const base = integrationBase({ root, candidate: commit });
		if ("why" in base) throw new Error(base.why);
		const files = changed(base.sha).filter(
			(path) => isMutable(path) && !isIn(groups, path),
		);
		return [files.length, ...files.slice(0, SHOWN_FILES)].join(", ");
	});
	return [
		...groups.map(lineOf),
		`test groups: changed production files of the branch in no group: ${uncovered}`,
		"test groups: information only, as the list may have gaps: the full suite still runs once at the end",
	];
};
