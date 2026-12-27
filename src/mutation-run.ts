// mutation-run.ts: the command of `odin queue --mutation <base>`: the project's own
// `mutation.command` (.odin/config.json) on the files the candidate changes, so that no
// agent mutates the whole project outside the queue. Odin chooses no tool and writes no
// tool's options: the command says where the files go (mutation-words.mjs).
//
// The candidate is HEAD, since a mutation tool reads the work tree: a tracked file with
// uncommitted changes is refused. The files are those that `<merge-base of base and
// HEAD>..HEAD` adds or changes, less what no tool should mutate: a file that is no source
// code, a test or its support, a tool's config, a generated file. A command with no place
// for the files runs whole, and the notes say so: Odin never claims a scope it did not give.
//
// Importable: mutationRun, isMutable.

import { takesFiles, withFiles } from "../skills/_shared/mutation-words.mjs";
import { loadOdinConfig, sharedNote } from "../skills/_shared/odin-config.mjs";
import { commandProblem } from "../skills/_shared/shell-need.mjs";
import {
	isGenerated,
	isSource,
	isTestTree,
	isToolConfig,
} from "../skills/_shared/source-vocab.mjs";
import { resolveRangeEnds } from "./evidence-range.ts";
import { gitProblem, runGit } from "./git.ts";
import { changedPaths } from "./git-rev.ts";

/** What to run, from `root` (the work tree's top folder), and what to say about it; a
    null `command` when the candidate changes nothing to mutate, the first note saying so. */
export type MutationRun = {
	readonly root: string;
	readonly command: readonly string[] | null;
	readonly notes: readonly string[];
};

const NOT_CONFIGURED =
	"no mutation command is configured: set mutation.command in .odin/config.json";

const commandAt = (root: string): readonly string[] => {
	const { command } = loadOdinConfig(root).mutation;
	if (command === null) throw new Error(NOT_CONFIGURED);
	const problem = commandProblem("mutation.command", command);
	if (problem !== null) throw new Error(problem);
	return command;
};

/** Throws when a tracked file differs from HEAD: the run would judge no commit. */
const requireCandidate = (root: string): void => {
	const run = runGit(root, ["status", "--porcelain", "--untracked-files=no"]);
	if (!run.ok) throw new Error(`git status failed: ${gitProblem(run)}`);
	if (run.stdout.trim() !== "")
		throw new Error(
			"tracked files have uncommitted changes: commit them first, a mutation run judges the candidate commit",
		);
};

/** Production code: what a mutation run may change. */
export const isMutable = (path: string): boolean =>
	isSource(path) &&
	!isTestTree(path) &&
	!isToolConfig(path) &&
	!isGenerated(path);

/** Characters that a tool reading its files as patterns takes for more than a name. */
const PATTERN = /[*?[\]{}()!]/;

/** `[<what>: <names>]`, or nothing without names. */
const named = (what: string, names: readonly string[]): string[] =>
	names.length === 0 ? [] : [`${what}: ${names.join(", ")}`];

/** `2 files changed`, with how many of them are deletions. */
const changedText = (all: number, deleted: number): string =>
	`${all} ${all === 1 ? "file" : "files"} changed${deleted === 0 ? "" : ` (${deleted} deleted)`}`;

const NOT_SCOPED =
	"not scoped: mutation.command has no {files} or {files:,}, so it decides itself what it mutates";

/** The mutation run of the work tree at `cwd` against `base`; throws when it cannot be
    told: no command configured, a revision that names no commit, a changed tree. */
export const mutationRun = (cwd: string, base: string): MutationRun => {
	const { root, mergeBase, head } = resolveRangeEnds(
		cwd,
		{ base, head: "HEAD" },
		{ base: "--mutation", head: "HEAD", purpose: "mutate" },
	);
	const words = commandAt(root);
	requireCandidate(root);
	const range = { from: mergeBase, to: head };
	const changed = changedPaths(root, range, "d");
	const files = changed.filter(isMutable);
	const all = changedPaths(root, range).length;
	const of = changedText(all, all - changed.length);
	const between = `${mergeBase.slice(0, 12)}..${head.slice(0, 12)}`;
	const leftOut = named(
		"left out as test support, a tool config or generated",
		changed.filter((path) => isSource(path) && !isMutable(path)),
	);
	const from = sharedNote(root);
	if (files.length === 0) {
		const none = `nothing to mutate: ${of} in ${between}, no source code to mutate; the command did not run`;
		return { root, command: null, notes: [none, ...leftOut, ...from] };
	}
	if (!takesFiles(words))
		return { root, command: words, notes: [NOT_SCOPED, ...from] };
	return {
		root,
		command: withFiles(words, files),
		notes: [
			`mutating ${files.length} of the ${of} in ${between}`,
			...leftOut,
			...named(
				"a tool that reads its files as patterns may skip these; check its report",
				files.filter((path) => PATTERN.test(path)),
			),
			...from,
		],
	};
};
