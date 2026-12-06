// reprove-red.ts — `odin reprove-red --commit <rev> [--base <rev>] [--test <path>::<name>]...
// [--link <path>]... [--env <NAME>=<value>]... [--timeout <seconds>] [--in <folder>] --
// <executable> [args...]`:
// reprove-red.mjs's re-proof in-process, as a judging command. The flags are the helper's
// own (its parser reads them), so a `data.reprove` line of `odin preflight` runs unchanged.
//
// The verdict reads the same result object the helper's CLI text is printed from
// (runReproveRed):
//   - a red run (`red` or `red (import)`) with every named test `failed` or
//     `failed-import`, or naming none -> acceptable, exit 0;
//   - a named test `passed`, `skipped`, `mixed`, `not-found` or `failed-to-load`, or a
//     `green` or `no-tests` run -> changes-required, exit 1;
//   - a `red (import)` run that left named tests `unavailable` (pytest stopped collecting)
//     -> uncertain, exit 0, never proven: `data.rerun` holds a ready call per
//     unavailable test, to re-prove it separately;
//   - a broken call (bad arguments, an unknown revision, a timeout, ...), a `result:
//     broken: <why>` run (an import leak, a missing import record, pytest's exit 2/4 that
//     is not the slice's import, ...) or a `red` run whose promised report is unreadable
//     (its named tests `unavailable`) -> verdict broken, data null, exit 2, the helper's
//     lines in `diagnostics`.
// Intended differences from the helper's CLI, which exits 0 for every run it reports and
// 2 only for a broken call: here a green or no-tests run is exit 1, and a broken run or
// an unreadable report under a red run is exit 2. The caller's folder is the canonical
// one every odin command runs in (cli.ts), so a caller in a junction to the repository
// runs as if inside it.

import {
	type Bucket,
	formatReproveRed,
	type ReproveResult,
	ReproveUsageError,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";

const USAGE =
	"odin reprove-red --commit <rev> [--base <rev>] [--test <path>::<name>]... [--link <path>]... [--env <NAME>=<value>]... [--timeout <seconds>] [--in <folder>] -- <executable> [args...]";

/** What a named test's bucket says about the slice's red. */
const BUCKETS = {
	failed: "red",
	"failed-import": "red",
	passed: "not-red",
	skipped: "not-red",
	mixed: "not-red",
	"failed-to-load": "not-red",
	"not-found": "not-red",
	unavailable: "unavailable",
} as const satisfies Record<Bucket, "red" | "not-red" | "unavailable">;

const OUTCOMES = ["red", "red (import)", "green", "no-tests"] as const;

type Judgement =
	| {
			readonly verdict: "acceptable" | "changes-required" | "uncertain";
			readonly exitCode: 0 | 1;
	  }
	| { readonly broken: string };

const ACCEPTABLE = { verdict: "acceptable", exitCode: 0 } as const;
const CHANGES = { verdict: "changes-required", exitCode: 1 } as const;
const UNCERTAIN = { verdict: "uncertain", exitCode: 0 } as const;

/** The verdict on one re-proof (see the header). */
const judge = (result: ReproveResult): Judgement => {
	if (result.outcome === "broken")
		return { broken: `run broken: ${result.broken}` };
	if (result.outcome === "green" || result.outcome === "no-tests")
		return CHANGES;
	const kinds = new Set(result.tests.map(({ bucket }) => BUCKETS[bucket]));
	if (kinds.has("not-red")) return CHANGES;
	if (!kinds.has("unavailable")) return ACCEPTABLE;
	if (result.outcome === "red (import)") return UNCERTAIN;
	return {
		broken: `report ${result.report}: named tests unavailable in a red run`,
	};
};

/** The call that re-proves the named test `id` alone: this call's revisions (as full
    SHAs), links, timeout, run folder and command, ready to append to `odin reprove-red`
    in a POSIX shell (quoted by shell-word.mjs). */
const rerunCall = (result: ReproveResult, id: string): string => {
	const { call } = result;
	const words = [
		"--commit",
		result.commit,
		...(call.base === undefined ? [] : ["--base", result.base]),
		"--test",
		id,
		...call.links.flatMap((link) => ["--link", link]),
		...call.env.flatMap((pair) => ["--env", pair]),
		"--timeout",
		String(call.timeout),
		...(call.in === undefined ? [] : ["--in", call.in]),
		"--",
		...call.command,
	];
	return shellLine(words);
};

const DIAGNOSTIC = "diagnostic: ";
const LOAD_ERROR = "load-error: ";

const withoutPrefix = (line: string, prefix: string): string =>
	line.startsWith(prefix) ? line.slice(prefix.length) : line;

/** The `data` of an ok envelope. */
const dataOf = (result: ReproveResult) => ({
	outcome: result.outcome,
	commit: result.commit,
	base: result.base,
	args: [...result.args],
	runner: [...(result.runner ?? [])],
	exit: result.exit ?? null,
	log: result.log ?? null,
	report: result.report ?? null,
	copied: result.header.filter((line) => !line.startsWith(DIAGNOSTIC)),
	tests: result.tests.map(({ id, bucket, reason }) => ({
		id,
		bucket,
		reason: reason ?? null,
	})),
	load_errors: result.loadErrors.map((line) => withoutPrefix(line, LOAD_ERROR)),
	rerun: result.tests
		.filter(({ bucket }) => bucket === "unavailable")
		.map(({ id }) => rerunCall(result, id)),
});

/** The run's `diagnostic:` lines: the copy plan's, then the run's. */
const diagnosticsOf = (result: ReproveResult): string[] =>
	[...result.header, ...result.diagnostics]
		.filter((line) => line.startsWith(DIAGNOSTIC))
		.map((line) => withoutPrefix(line, DIAGNOSTIC));

const summaryOf = (result: ReproveResult): string => {
	const counts = new Map<Bucket, number>();
	for (const { bucket } of result.tests)
		counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
	const named = [...counts].map(([bucket, n]) => `${n} ${bucket}`).join(", ");
	return `reprove-red ${result.outcome} at ${result.commit.slice(0, 12)}: ${named || "no named test"}`;
};

/** The helper's result, a call its parser rejects thrown as a UsageError. */
const reproveOf = (args: readonly string[], cwd: string): ReproveResult => {
	try {
		return runReproveRed({ args, cwd });
	} catch (error) {
		if (error instanceof ReproveUsageError) throw new UsageError(error.message);
		throw error;
	}
};

const TEST = schema.object({
	id: schema.string(),
	bucket: schema.oneOfValues(Object.keys(BUCKETS)),
	reason: schema.oneOf(schema.string(), schema.null()),
});
const LIST = schema.array(schema.string());
const OR_NULL = (of: ReturnType<typeof schema.string>) =>
	schema.oneOf(of, schema.null());

const DATA_SCHEMA = schema.object({
	outcome: schema.oneOfValues(OUTCOMES),
	commit: schema.string(),
	base: schema.string(),
	args: LIST,
	runner: LIST,
	exit: OR_NULL(schema.integer()),
	log: OR_NULL(schema.string()),
	report: OR_NULL(schema.string()),
	copied: LIST,
	tests: schema.array(TEST),
	load_errors: LIST,
	rerun: LIST,
});

export const reproveRedCommand: Command = {
	name: "reprove-red",
	summary:
		"Re-prove a slice's red: run its tests on the base in a scratch copy and judge the result.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const result = reproveOf(args, cwd);
		const judgement = judge(result);
		if ("broken" in judgement)
			return {
				status: "broken",
				summary: judgement.broken,
				diagnostics: formatReproveRed(result).trimEnd().split("\n"),
			};
		return {
			status: "ok",
			...judgement,
			summary: summaryOf(result),
			data: dataOf(result),
			diagnostics: diagnosticsOf(result),
		};
	},
};
