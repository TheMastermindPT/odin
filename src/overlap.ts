// overlap.ts: `odin overlap [--worktree <path>]...`, the pair check of features that run
// in their own linked worktrees (overlap-pairs.ts). With no --worktree it checks every
// linked worktree whose branch names a feature at work; with one, that worktree against
// each of those; with more, the pairs among them. A path is the worktree whatever its
// case on Windows, a trailing slash or a relative form. Read only.
// Exit 0: every pair clear, shared-guides or unknown, with clean trial merges (or none
// available). Exit 1: a pair where one feature needs the other (refused), with shared
// source files, or with a conflicting trial merge. Exit 2: broken.
//
// Importable: overlapCommand.

import { resolve } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { KINDS } from "./overlap-kinds.ts";
import {
	activePaths,
	type Check,
	checkPairs,
	clearNote,
	isFlagged,
	pairLines,
	type Reader,
	readerOf,
} from "./overlap-pairs.ts";
import { pathsOf } from "./run-fleet.ts";
import { isSame } from "./run-target.ts";
import { type Repo, readRepo } from "./status-git.ts";

const USAGE = "odin overlap [--worktree <path>]...";

const OPTIONS = { worktree: { type: "string", multiple: true } } as const;

/** The worktree of the repository that `given` names, from `cwd`. */
const worktreeAt = (repo: Repo, cwd: string, given: string): string => {
	const wanted = realPosix(resolve(cwd, given));
	const found = pathsOf(repo).find((path) => isSame(path, wanted));
	if (found === undefined)
		throw new UsageError(
			`${given} is no worktree of this repository that is there now`,
		);
	return found;
};

/** The worktrees the call names, each once. */
const namedPaths = (repo: Repo, cwd: string, given: readonly string[]) => {
	const paths = given.map((one) => worktreeAt(repo, cwd, one));
	const twice = paths.find((path, i) => paths.indexOf(path) !== i);
	if (twice !== undefined)
		throw new UsageError(`${twice} is named twice: give each worktree once`);
	return paths;
};

/** The worktrees to check, and the one each pair must hold (null for every pair). */
const scopeOf = (
	repo: Repo,
	{ cwd, given, read }: { cwd: string; given: readonly string[]; read: Reader },
) => {
	const diagnostics: string[] = [];
	const active = activePaths(repo, diagnostics, read);
	const named = namedPaths(repo, cwd, given);
	const [only] = named;
	if (named.length > 1) return { paths: named, only: null, diagnostics };
	if (only === undefined) return { paths: active, only: null, diagnostics };
	const others = active.filter((path) => path !== only);
	return { paths: [only, ...others], only, diagnostics };
};

const countText = ({ pairs }: Check): string => {
	if (pairs.length === 0)
		return "fewer than two features at work: no pair to check";
	const counts = KINDS.flatMap((kind) => {
		const n = pairs.filter((p) => p.result === kind).length;
		return n === 0 ? [] : [`${n} ${kind}`];
	});
	return `${pairs.length} pair${pairs.length === 1 ? "" : "s"}: ${counts.join(", ")}`;
};

const linesOf = ({ pairs }: Check): string[] => [
	...pairs.flatMap(pairLines),
	...(pairs.some((p) => p.result === "clear") ? [clearNote] : []),
];

const resultOf = (check: Check, before: readonly string[]): CommandResult => {
	const diagnostics = [...before, ...check.diagnostics];
	const lines = linesOf(check);
	const refused = check.pairs.find((p) => p.result === "depends");
	const summary =
		refused === undefined
			? countText(check)
			: `refused: ${refused.reason}; run them one after the other`;
	return {
		status: "ok",
		exitCode: check.pairs.some(isFlagged) ? 1 : 0,
		summary,
		data: { pairs: check.pairs },
		diagnostics,
		text: `${[summary, ...lines].join("\n")}\n`,
	};
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const repo = readRepo(cwd);
	const read = readerOf();
	const given = values.worktree ?? [];
	const { paths, only, diagnostics } = scopeOf(repo, { cwd, given, read });
	return resultOf(checkPairs(repo, paths, { only, read }), diagnostics);
};

const TEXT = schema.string();
const TEXTS = schema.array(TEXT);
const MAYBE = schema.oneOf(TEXT, schema.null());

const PAIR_SCHEMA = schema.object({
	worktrees: TEXTS,
	features: schema.array(MAYBE),
	result: schema.oneOfValues(KINDS),
	reason: TEXT,
	map: MAYBE,
	/** With `depends`, the worktree of the feature that needs the other. */
	needs: MAYBE,
	notes: TEXTS,
	shared: schema.object({ source: TEXTS, guides: TEXTS }),
	merge: schema.object({
		status: schema.oneOfValues(["clean", "conflict", "not-available"]),
		files: TEXTS,
		why: MAYBE,
	}),
});

export const overlapCommand: Command = {
	name: "overlap",
	summary:
		"Say which features in their own worktrees may run together: shared files, map dependencies and a trial merge.",
	usage: USAGE,
	judges: false,
	dataSchema: schema.object({ pairs: schema.array(PAIR_SCHEMA) }),
	run: (args, { cwd }) => run(args, cwd),
};
