// reprove-follow-up.ts: the runs `odin reprove-red` adds after a `red (import)` run that
// left named tests `unavailable` (odin#69). The runner stopped on one file's import red
// before it reached the others (pytest stops at a collection error), so the named tests
// of each other file are re-proved in a run of their own: the call `data.rerun` would
// list, made for every unavailable test of that file at once. One round only, and never
// for a refactor pin (`--expect green`): its `data.rerun` calls stay for the caller.
//
// Each test keeps the bucket its own run gave it, so no test reads red without having
// run; a test still `unavailable` after its own run keeps its `data.rerun` call. A
// follow-up run that is broken makes the whole re-proof broken, never red.

import type { ReproveResult } from "../skills/_shared/reprove-red.mjs";

/** One follow-up run: the file whose named tests it re-proved, and its result. */
export type FollowUp = {
	readonly file: string;
	readonly result: ReproveResult;
};

/** The words that re-prove the named tests `ids` alone: this call's revisions (as full
    SHAs), links, support overlays, timeout, run folder and command, ready to follow
    `odin reprove-red`. */
export const rerunWords = (
	result: ReproveResult,
	ids: readonly string[],
): string[] => {
	const { call } = result;
	const repeat = call.repeat ?? 1;
	return [
		// First, so they stay ahead of `--`.
		...(call.expect === "green" ? ["--expect", "green"] : []),
		...(repeat > 1 ? ["--repeat", String(repeat)] : []),
		...(call.shadow === undefined ? [] : ["--shadow", call.shadow]),
		"--commit",
		result.commit,
		...(call.base === undefined ? [] : ["--base", result.base]),
		...ids.flatMap((id) => ["--test", id]),
		...call.links.flatMap((link) => ["--link", link]),
		...call.supports.flatMap((path) => ["--support", path]),
		...call.env.flatMap((pair) => ["--env", pair]),
		"--timeout",
		String(call.timeout),
		...(call.in === undefined ? [] : ["--in", call.in]),
		"--",
		...call.command,
	];
};

/** The file of a named test `<path>::<name>`. */
const fileOf = (id: string): string => id.split("::")[0] ?? id;

/** The follow-up runs of `result`, each through `run` (the helper with these words). */
export const followUpsOf = (
	result: ReproveResult,
	run: (args: readonly string[]) => ReproveResult,
): FollowUp[] => {
	if (result.outcome !== "red (import)" || result.call.expect === "green")
		return [];
	const left = result.tests
		.filter(({ bucket }) => bucket === "unavailable")
		.map(({ id }) => id);
	const files = [...new Set(left.map(fileOf))];
	return files.map((file) => ({
		file,
		result: run(
			rerunWords(
				result,
				left.filter((id) => fileOf(id) === file),
			),
		),
	}));
};

/** `result` with each unavailable test as its follow-up run read it; an incomplete
    child import record in any run counts (odin#22). */
export const withFollowUps = (
	result: ReproveResult,
	followUps: readonly FollowUp[],
): ReproveResult => {
	if (followUps.length === 0) return result;
	const later = new Map(
		followUps.flatMap(({ result: r }) => r.tests.map((t) => [t.id, t])),
	);
	return {
		...result,
		tests: result.tests.map((t) =>
			t.bucket === "unavailable" ? (later.get(t.id) ?? t) : t,
		),
		childRecordsIncomplete:
			result.childRecordsIncomplete ||
			followUps.some((f) => f.result.childRecordsIncomplete),
	};
};

/** Why the re-proof is broken: the first follow-up run that is, or undefined. */
export const brokenFollowUp = (
	followUps: readonly FollowUp[],
): string | undefined => {
	const broken = followUps.find((f) => f.result.outcome === "broken");
	return broken?.result.outcome === "broken"
		? `follow-up run of ${broken.file} broken: ${broken.result.broken}`
		: undefined;
};

/** The `diagnostic:` line of each follow-up run. */
export const followUpLines = (followUps: readonly FollowUp[]): string[] =>
	followUps.map(
		({ file, result }) =>
			`the runner stopped before ${file}; re-proved it in its own run: ${result.outcome}`,
	);

/** `data.follow_ups`: each run's tests, outcome, exit code, log and report. */
export const followUpData = (followUps: readonly FollowUp[]) =>
	followUps.map(({ result }) => ({
		tests: result.tests.map(({ id }) => id),
		outcome: result.outcome,
		exit: result.exit ?? null,
		log: result.log ?? null,
		report: result.report ?? null,
	}));
