// cross-range.ts — the range packet `odin cross run --role review --base <B> --rev <R>`
// builds when no `--packet` is given: a title `Review of <B7>..<R7>`, the range, the
// commits (`git log --oneline --no-merges B..R`, capped at 200 with a count of the
// rest), the changed files (`git diff --name-status B R`, capped at 500 likewise), the
// repository's rule files for the changed paths the way `odin packet` lists them
// (packet-rules.ts) but from R's tree, so each one is in the reviewer's detached
// worktree (an untracked or git-ignored one, such as `.odin/guidance`, is left out, as
// one packet line says), and one line saying what to do. The run gates it like any packet
// and writes it to its `in/` folder as packet.md.
//
// A changed file is listed as `<status> <path>` (a rename or copy as `<status> <old> ->
// <new>`) without backticks. The packet says which of its lines list which paths
// (`listed`), so the pre-send gate checks each such line as its paths, with
// `secrets.allow`, the way the patch gate does (cross-gate.ts gateListedPacket); the
// commit subjects and the rest are gated with no allow-list.

import type { ListedPaths } from "./cross-gate.ts";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { bullets, code } from "./packet-model.ts";
import { NO_RULE_FILES, type RuleTree, ruleFilesIn } from "./packet-rules.ts";
import type { AbsPath } from "./packet-types.ts";

const COMMIT_CAP = 200;
const FILE_CAP = 500;

/** One changed file: its `<status> <path>` line and the path or paths it names. */
type Change = {
	readonly line: string;
	readonly paths: readonly string[];
};

/** What a range packet says. */
export type RangeFacts = {
	readonly base: string;
	readonly rev: string;
	/** `git log --oneline` lines, newest first. */
	readonly commits: readonly string[];
	readonly changed: readonly Change[];
	/** The rule files that apply to the changed paths. */
	readonly rules: readonly string[];
};

/** A built range packet: its text, and which of its lines list which changed paths
    (the pre-send gate checks those as paths, with `secrets.allow`). */
export type RangePacket = {
	readonly text: string;
	readonly listed: ListedPaths;
};

/** The first `cap` of `items`, then a `… n more` line for the rest. */
const capped = (items: readonly string[], cap: number): string[] =>
	items.length > cap
		? [...items.slice(0, cap), `… ${items.length - cap} more`]
		: [...items];

/** The packet of `facts`. */
export const rangePacketText = (facts: RangeFacts): RangePacket => {
	const head = [
		`# Review of ${facts.base.slice(0, 7)}..${facts.rev.slice(0, 7)}`,
		"",
		`Range: ${code(`${facts.base}..${facts.rev}`)}`,
		"",
		"## Commits",
		"",
		"From `git log --oneline --no-merges <base>..<rev>`:",
		"",
		bullets(capped(facts.commits, COMMIT_CAP), "none"),
		"",
		"## Changed files",
		"",
		"From `git diff --name-status <base> <rev>`:",
		"",
	]
		.join("\n")
		.split("\n");
	const first = head.length + 1;
	const listed = new Map(
		facts.changed
			.slice(0, FILE_CAP)
			.map((change, i) => [first + i, change.paths] as const),
	);
	const lines = facts.changed.map((change) => change.line);
	const text = [
		...head,
		bullets(capped(lines, FILE_CAP), "none"),
		"",
		"## Rules that apply to the changed paths (read them)",
		"",
		`Listed from the tree of ${facts.rev.slice(0, 7)}, so each is in the reviewed checkout; git-ignored files such as .odin/guidance are left out.`,
		"",
		bullets(facts.rules.map(code), NO_RULE_FILES),
		"",
		"## What to do",
		"",
		"Review ../in/diff.patch and answer in the review schema.",
		"",
	].join("\n");
	return { text, listed };
};

/** The repository and the verified range of a run. */
export type Range = {
	readonly top: AbsPath;
	readonly base: string;
	readonly rev: string;
};

/** The stdout of `git ...args` in the range's repository; throws when git fails. */
const gitOut = (range: Range, args: readonly string[]): string => {
	const run = runGit(range.top, args);
	if (!run.ok)
		throw new Error(`git ${args[0]} of the range failed: ${gitProblem(run)}`);
	return run.stdout;
};

/** The changes of `git diff --name-status -z` fields: a rename or copy has two paths. */
const changesOf = (fields: readonly string[]): Change[] => {
	const changes: Change[] = [];
	for (let i = 0; i < fields.length; ) {
		const status = fields[i] ?? "";
		const width = /^[RC]/.test(status) ? 2 : 1;
		const paths = fields.slice(i + 1, i + 1 + width);
		changes.push({ line: `${status} ${paths.join(" -> ")}`, paths });
		i += 1 + width;
	}
	return changes;
};

/** The tree of `rev`: the files `git ls-tree` lists, each read with `git show`. The
    reviewer's detached worktree holds exactly these, so a rule file listed from it
    opens there, and a git-ignored or untracked one is never listed. */
const revTree = (range: Range): RuleTree => {
	const files = new Set(
		nulFields(gitOut(range, ["ls-tree", "-r", "-z", "--name-only", range.rev])),
	);
	return {
		has: (path) => files.has(path),
		read: (path) => gitOut(range, ["show", `${range.rev}:${path}`]),
	};
};

/** The range packet of `range`, read from git, its rule files from `rev`'s tree;
    throws when git fails. */
export const rangePacket = (range: Range): RangePacket => {
	const between = `${range.base}..${range.rev}`;
	const log = gitOut(range, [
		"log",
		"--oneline",
		"--no-merges",
		"--no-decorate",
		"--no-color",
		between,
	]);
	const changes = changesOf(
		nulFields(
			gitOut(range, [
				"diff",
				"--name-status",
				"-z",
				"--no-color",
				range.base,
				range.rev,
			]),
		),
	);
	return rangePacketText({
		base: range.base,
		rev: range.rev,
		commits: log.split("\n").filter((line) => line !== ""),
		changed: changes,
		rules: ruleFilesIn(
			revTree(range),
			changes.flatMap((c) => c.paths),
		),
	});
};
