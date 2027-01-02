// reprove-follow-up.ts: the runs `odin reprove-red` adds after a `red (import)` run that
// left named tests `unavailable` (odin#69). The runner stopped on one file's import red
// before it reached the others (Playwright at a spec it cannot load; a Python call names one
// test), so the named tests of each other file get a run of their own: the call `data.rerun` would
// list, made for every unavailable test of that file at once. One round only, and never
// for a refactor pin (`--expect green`): its `data.rerun` calls stay for the caller.
// At most FOLLOW_UP_CAP files run; the rest keep their `data.rerun` calls and are named.
//
// Each test keeps the bucket its own run gave it, so no test reads red without having
// run; a test still `unavailable` after its own run keeps its `data.rerun` call. A
// follow-up run the command would judge broken on its own (a broken run, or a red run
// whose promised report is unreadable) makes the whole re-proof broken, never red. Each
// run's own `diagnostic:` lines are carried through under its file. These runs are at the
// base only: the call's one run on the commit (green-half.ts) comes after them and holds
// every named test.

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

/** The most files a re-proof re-runs on their own. */
export const FOLLOW_UP_CAP = 10;

/** The follow-up runs of a re-proof, and the files left past the cap. */
export type FollowUpPlan = {
	readonly runs: readonly FollowUp[];
	readonly skipped: readonly string[];
};

/** The follow-up runs of `result`, each through `run` (the helper with these words). */
export const followUpsOf = (
	result: ReproveResult,
	run: (args: readonly string[]) => ReproveResult,
): FollowUpPlan => {
	if (result.outcome !== "red (import)" || result.call.expect === "green")
		return { runs: [], skipped: [] };
	const left = result.tests
		.filter(({ bucket }) => bucket === "unavailable")
		.map(({ id }) => id);
	const files = [...new Set(left.map(fileOf))];
	return {
		runs: files.slice(0, FOLLOW_UP_CAP).map((file) => ({
			file,
			result: run(
				rerunWords(
					result,
					left.filter((id) => fileOf(id) === file),
				),
			),
		})),
		skipped: files.slice(FOLLOW_UP_CAP),
	};
};

const DIAGNOSTIC = "diagnostic: ";

/** A run's `diagnostic:` lines, without the prefix: the copy plan's, then the run's. */
export const runDiagnostics = (result: ReproveResult): string[] =>
	[...result.header, ...result.diagnostics]
		.filter((line) => line.startsWith(DIAGNOSTIC))
		.map((line) => line.slice(DIAGNOSTIC.length));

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
		unchangedRed: [result, ...followUps.map((f) => f.result)].flatMap(
			(r) => r.unchangedRed,
		),
	};
};

/** Why the re-proof is broken: the first follow-up run `judge` calls broken, or
    undefined. */
export const brokenFollowUp = (
	followUps: readonly FollowUp[],
	judge: (result: ReproveResult) => object,
): string | undefined => {
	for (const { file, result } of followUps) {
		const judged = judge(result);
		if ("broken" in judged)
			return `follow-up run of ${file} broken: ${String(judged.broken)}`;
	}
	return undefined;
};

/** The `diagnostic:` lines of the follow-up runs: one per run, then its own, under its
    file; last, the files the cap left out. */
export const followUpLines = ({ runs, skipped }: FollowUpPlan): string[] => [
	...runs.flatMap(({ file, result }) => [
		`the runner stopped before ${file}; re-proved it in its own run: ${result.outcome}`,
		...runDiagnostics(result).map((line) => `${file}: ${line}`),
	]),
	...(skipped.length === 0
		? []
		: [
				`follow-up runs capped at ${FOLLOW_UP_CAP} files; these keep their data.rerun calls: ${skipped.join(", ")}`,
			]),
];

/** `data.follow_ups`: each run's tests, outcome, exit code, log and report. */
export const followUpData = (followUps: readonly FollowUp[]) =>
	followUps.map(({ result }) => ({
		tests: result.tests.map(({ id }) => id),
		outcome: result.outcome,
		exit: result.exit ?? null,
		log: result.log ?? null,
		report: result.report ?? null,
	}));
