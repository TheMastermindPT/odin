// reprove-red.ts — `odin reprove-red [--commit <rev>] [--base <rev>] [--test <path>::<name>]...
// [--link <path>]... [--support <path>]... [--env <NAME>=<value>]... [--timeout <seconds>]
// [--in <folder>] [--repeat <n>] [--expect red|green] [--language python|other]
// -- <executable> [args...]`:
// reprove-red.mjs's re-proof in-process, as a judging command. The flags are the helper's
// own (its parser reads them), so a `data.reprove` line of `odin preflight` runs unchanged.
//
// The verdict reads the same result object the helper's CLI text is printed from
// (runReproveRed):
//   - a red run (`red` or `red (import)`) with every named test `failed` or
//     `failed-import`, or naming none, whose tests then pass on the commit itself
//     (green-half.ts) -> acceptable, exit 0. One that fails there -> changes-required,
//     exit 1; one nobody can tell -> uncertain, exit 0, never proven. Each red test's own
//     half and why are its `green` and `green_why`, the run on the commit is `data.green`
//     (null when no test was red), and a `not green ...` or `cannot tell ...` line names
//     them in `diagnostics`;
//   - a named test `passed`, `skipped`, `mixed`, `not-found`, `failed-to-load` or
//     `flaky`, or a `failed-to-load` (odin#1: a whole run, no test named, with a load
//     that is not the slice's import red), `green`, `no-tests` or `flaky` run
//     -> changes-required, exit 1, its summary `reprove-red <outcome> at <sha>: ...`; a
//     flaky one (`--repeat`: red in some runs only) is never proven, its summary
//     `flaky red: <test> red in k/n runs`;
//   - but a `mixed` test is red when it is one table whose failed cases are red and whose
//     other cases passed at the base (a slice that adds a row; reprove-cases.mjs): its
//     green half then asks every case to pass on the commit. A mixed test has its
//     `red_cases` in `data.tests`, one whose red does not count `mixed_why` too, with its
//     green half for the developer to judge; a diagnostic says either;
//   - a Python call that names more than one test -> broken, exit 2, with the calls to make
//     instead: nothing runs and nothing is recorded (reprove-args.mjs refuseSeveral);
//   - a `red (import)` run that left named tests `unavailable` (Playwright stopped on a
//     spec's import red before any test, or pytest on a file the command names): first each other
//     file's unavailable tests run on their own (reprove-follow-up.ts, odin#69; not for
//     a refactor pin), each test then judged by the bucket its own run gave it, the
//     runs in `data.follow_ups` and one `diagnostic:` line each, a broken one making
//     the re-proof broken. A test still unavailable -> uncertain, exit 0, never
//     proven: `data.rerun` holds a ready call per unavailable test, to re-prove it
//     separately;
//   - a broken call (bad arguments, an unknown revision, a timeout, ...), a `result:
//     broken: <why>` run (an import leak, a missing import record, pytest's exit 2/4 that
//     is not the slice's import, ...) or a `red` run whose promised report is unreadable
//     (its named tests `unavailable`) -> verdict broken, data null, exit 2, the helper's
//     lines in `diagnostics`.
// A Python child process whose import record is incomplete (`childRecordsIncomplete`,
// odin#22: it exited without atexit, so its module list is partial) turns a run that
// would be acceptable into uncertain, exit 0, its `diagnostic:` line in `diagnostics`.
// So does a red that rests on a test the slice left unchanged since its base
// (`unchangedRed`, reprove-unchanged.mjs), listed in `data.unchanged_red` (absent when
// there is none): it may stand for a behaviour only when a Test line of the slice's
// contract names it, the slice being the one the proof record is written under.
// The order broken > changes-required > uncertain > acceptable holds, so a worse verdict
// is never softened; under `--repeat` any run's child record counts.
// Under `--expect green` (a refactor pin, `Expected red: none — refactor pin`) the
// verdict is reprove-pin.mjs's instead, the one the helper prints as its `pin:` line:
// every named test passed at the base -> acceptable, exit 0; any other bucket, or a
// whole run that is not green -> changes-required, exit 1, its summary saying why per
// bucket; `unavailable` under a `red (import)` run -> uncertain, exit 0, `data.rerun`
// calls carrying `--expect green`; a broken run -> broken. `data.expect` echoes an
// `--expect` given, and is absent without one. `data.support_overlaid` lists the
// support files the call overlays with `--support` (odin#6), sorted, `[]` for none; with
// one, `data.support_notes` says of each inside `src` that nobody checked who uses it, for
// the developer who accepts the slice (`odin accept` shows it: proof-read.ts).
// Intended differences from the helper's CLI, which exits 0 for every run it reports and
// 2 only for a broken call: here a green or no-tests run is exit 1, and a broken run or
// an unreadable report under a red run is exit 2. The caller's folder is the canonical
// one every odin command runs in (cli.ts), so a caller in a junction to the repository
// runs as if inside it. Each judged run is appended to `<git-dir>/odin/verdicts.jsonl`
// (verdict-log.ts recordRun; a usage error is not) and to the proof record
// (proof-log.ts), its slice the one `--slice-file <path>` names (with `--slice <id>` for
// a file holding several contracts; both are taken before the helper's parser sees the
// words), else the slice file worked out, else the one `--commit` is.
// With no `--commit` (before `--`), the head of the slice built on the branch is re-proved
// against the slice's base, both worked out (call-context.ts) unless `--base` is given,
// and told in the `context:` diagnostic. A call with `--commit` keeps the helper's own
// default base. `next` names the next step (next-step.ts).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { isRedTest } from "../skills/_shared/reprove-cases.mjs";
import { pinVerdict } from "../skills/_shared/reprove-pin.mjs";
import {
	type Bucket,
	formatReproveRed,
	type NamedTest,
	openReprove,
	type ReproveResult,
	ReproveUsageError,
	type Split,
} from "../skills/_shared/reprove-red.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { type BrowserLimit, browserLimit } from "./browser-workers.ts";
import { fillContext } from "./call-context.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
	withGuidance,
} from "./contract.ts";
import {
	exitNote,
	type GreenHalf,
	greenData,
	greenHalfOf,
	greenLines,
	HALF_STATES,
} from "./green-half.ts";
import { reproveNext } from "./next-step.ts";
import {
	namedSupport,
	type ProofPlace,
	sliceIdOf,
	unwrittenTests,
} from "./proof-log.ts";
import {
	brokenFollowUp,
	type FollowUp,
	type FollowUpPlan,
	followUpData,
	followUpLines,
	followUpsOf,
	rerunWords,
	runDiagnostics,
	withFollowUps,
} from "./reprove-follow-up.ts";
import { placeProblem } from "./slice-place.ts";
import { casesOf, casesSaid } from "./table-cases.ts";
import { recordRun } from "./verdict-log.ts";
import { wholeRunOf } from "./whole-run.ts";

const USAGE =
	"odin reprove-red [--slice-file <path> [--slice <id>]] [--commit <rev>] [--base <rev>] [--test <path>::<name>]... [--link <path>]... [--support <path>]... [--env <NAME>=<value>]... [--timeout <seconds>] [--in <folder>] [--repeat <n>] [--expect red|green] [--language python|other] -- <executable> [args...]";

/** What a named test's bucket says about the slice's red (see kindOf for a table). */
const BUCKETS = {
	failed: "red",
	"failed-import": "red",
	passed: "not-red",
	skipped: "not-red",
	mixed: "not-red",
	"failed-to-load": "not-red",
	"not-found": "not-red",
	unavailable: "unavailable",
	flaky: "not-red",
} as const satisfies Record<Bucket, "red" | "not-red" | "unavailable">;

/** One run's outcomes; a `--repeat` above 1 may also be `flaky`. */
const RUN_OUTCOMES = [
	"red",
	"red (import)",
	"failed-to-load",
	"green",
	"no-tests",
] as const;
const OUTCOMES = [...RUN_OUTCOMES, "flaky"] as const;
const NOT_RED_RUNS: ReadonlySet<ReproveResult["outcome"]> = new Set([
	"failed-to-load",
	"green",
	"no-tests",
	"flaky",
]);

type Verdict = {
	readonly verdict: "acceptable" | "changes-required" | "uncertain";
	readonly exitCode: 0 | 1;
};
type Judgement = Verdict | { readonly broken: string };

const ACCEPTABLE = { verdict: "acceptable", exitCode: 0 } as const;
const CHANGES = { verdict: "changes-required", exitCode: 1 } as const;
const UNCERTAIN = { verdict: "uncertain", exitCode: 0 } as const;

const VERDICTS = {
	acceptable: ACCEPTABLE,
	"changes-required": CHANGES,
	uncertain: UNCERTAIN,
} as const;

/** True for a refactor pin's re-proof (`--expect green`). */
const isPin = (result: ReproveResult): boolean =>
	result.call.expect === "green";

type Summed = Judgement & { readonly summary?: string };

/** A refactor pin's verdict and its summary (reprove-pin.mjs, as the helper's `pin:`
    line says it). */
const judgePin = (result: ReproveResult): Summed => {
	const pin = pinVerdict(result);
	if ("broken" in pin) return pin;
	return {
		...VERDICTS[pin.verdict],
		summary: `reprove-pin ${pin.verdict} at ${result.commit.slice(0, 12)}: ${pin.reason}`,
	};
};

/** The verdict on a red proof: its run at the base (`judged`), and then its green half,
    which only ever makes it worse. */
const judgeBoth = (judged: Verdict, green: GreenHalf | null): Verdict => {
	if (judged.verdict === "changes-required" || green === null) return judged;
	const { state } = green.worst;
	if (state === "fails") return CHANGES;
	return state === "untold" ? UNCERTAIN : judged;
};

/** What the named test says about the slice's red: its bucket's word, but a `mixed` one is
    red when the red cases of its table count (reprove-cases.mjs). */
const kindOf = (test: NamedTest) =>
	isRedTest(test) ? "red" : BUCKETS[test.bucket];

/** The verdict on the run of a red re-proof at the base (see the header). */
export const judge = (result: ReproveResult): Judgement => {
	if (result.outcome === "broken")
		return { broken: `run broken: ${result.broken}` };
	if (NOT_RED_RUNS.has(result.outcome)) return CHANGES;
	const kinds = new Set(result.tests.map(kindOf));
	if (kinds.has("not-red")) return CHANGES;
	if (!kinds.has("unavailable"))
		return result.childRecordsIncomplete || result.unchangedRed.length > 0
			? UNCERTAIN
			: ACCEPTABLE;
	if (result.outcome === "red (import)") return UNCERTAIN;
	return {
		broken: `report ${result.report}: named tests unavailable in a red run`,
	};
};

/** The call that re-proves the named test `id` alone, ready to append to `odin
    reprove-red` in a POSIX shell (quoted by shell-word.mjs). */
const rerunCall = (result: ReproveResult, id: string): string =>
	shellLine(rerunWords(result, [id]));

const LOAD_ERROR = "load-error: ";

const withoutPrefix = (line: string, prefix: string): string =>
	line.startsWith(prefix) ? line.slice(prefix.length) : line;

/** A `--repeat` above 1's data: each run, and the time they took. */
const repeatsOf = ({ repeats, durationMs }: ReproveResult) =>
	repeats === undefined
		? {}
		: {
				repeats: repeats.map((run) => ({
					repeat: run.repeat,
					outcome: run.outcome,
					exit: run.exit,
					log: run.log,
					report: run.report ?? null,
					duration_ms: run.durationMs,
				})),
				duration_ms: durationMs,
			};

/** A named test's own green half; no field for a refactor pin, which has none. */
const greenOf = (
	result: ReproveResult,
	green: GreenHalf | null,
	id: string,
) => {
	const half = green?.tests.get(id);
	return isPin(result)
		? {}
		: { green: half?.state ?? null, green_why: half?.why ?? null };
};

/** What follows the red cases of a `mixed` test: why they do not count, or that the others
    passed, which holds only when no doubted one failed too. */
const afterCases = ({ why, unsure }: Split): string => {
	if (why !== null) return `, which is not its red: ${why}`;
	return unsure.length === 0 ? "; the others passed" : "";
};

/** One line per `mixed` test: its red cases with their failures, and whether they count. */
const caseLines = ({ tests }: ReproveResult): string[] =>
	tests.flatMap((test) => {
		const { id, split } = test;
		if (split === undefined) return [];
		const said = casesSaid(casesOf(test)) ?? "no red case";
		return [`${id}: at the base, ${said}${afterCases(split)}`];
	});

/** The `data` of an ok envelope; `follow_ups` only when a follow-up ran, so a call
    without one has the data it had before. */
const dataOf = (
	result: ReproveResult,
	followUps: readonly FollowUp[],
	green: GreenHalf | null,
) => ({
	outcome: result.outcome,
	commit: result.commit,
	base: result.base,
	args: [...result.args],
	runner: [...(result.runner ?? [])],
	exit: result.exit ?? null,
	log: result.log ?? null,
	report: result.report ?? null,
	copied: result.header.filter((line) => !line.startsWith("diagnostic: ")),
	support_overlaid: [...result.supportOverlaid],
	...(result.supportOverlaid.length === 0
		? {}
		: { support_notes: [...result.supportNotes] }),
	tests: result.tests.map((test) => ({
		id: test.id,
		bucket: test.bucket,
		reason: test.reason ?? null,
		...casesOf(test),
		...(test.runs === undefined ? {} : { runs: [...test.runs] }),
		...greenOf(result, green, test.id),
	})),
	...(isPin(result) ? {} : { green: greenData(green) }),
	load_errors: result.loadErrors.map((line) => withoutPrefix(line, LOAD_ERROR)),
	rerun: result.tests
		.filter(({ bucket }) => bucket === "unavailable")
		.map(({ id }) => rerunCall(result, id)),
	...repeatsOf(result),
	...(result.unchangedRed.length === 0
		? {}
		: { unchanged_red: [...result.unchangedRed] }),
	...(followUps.length === 0 ? {} : { follow_ups: followUpData(followUps) }),
	// Only when `--expect` is given, so a call without it has the data it had before.
	...(result.call.expect === undefined ? {} : { expect: result.call.expect }),
});

/** A flaky test and its red runs, as reprove-repeat.mjs counted them (a run with some red
    cases among them), or why its runs disagree when each had a red case. */
const flakyTest = ({ id, reason = "", runs = [] }: NamedTest): string => {
	const [counted] = /^red in \d+\/\d+ runs/.exec(reason) ?? [];
	if (counted !== undefined) return `${id} ${counted}`;
	return reason.startsWith("inconsistent")
		? `${id} red in 0/${runs.length} runs`
		: `${id}: ${reason}`;
};

/** Why a `flaky` re-proof is not proven: each flaky test's red runs, else the whole
    run's. */
const flakySummary = (result: ReproveResult): string => {
	const flaky = result.tests
		.filter(({ bucket }) => bucket === "flaky")
		.map(flakyTest);
	if (flaky.length > 0) return `flaky red: ${flaky.join("; ")}`;
	const runs = result.repeats ?? [];
	const red = runs.filter(({ outcome }) => outcome.startsWith("red")).length;
	return `flaky red: the whole run red in ${red}/${runs.length} runs`;
};

const summaryOf = (result: ReproveResult): string => {
	if (result.outcome === "flaky") return flakySummary(result);
	const counts = new Map<string, number>();
	for (const test of result.tests) {
		const { bucket } = test;
		const isPart = bucket === "mixed" && isRedTest(test);
		const word = isPart ? "red in some cases" : bucket;
		counts.set(word, (counts.get(word) ?? 0) + 1);
	}
	const named = [...counts].map(([bucket, n]) => `${n} ${bucket}`).join(", ");
	const child = result.childRecordsIncomplete
		? "; child import record incomplete"
		: "";
	const old = result.unchangedRed.length
		? "; its red rests on tests unchanged since the base"
		: "";
	return `reprove-red ${result.outcome} at ${result.commit.slice(0, 12)}: ${named || "no named test"}${child}${old}`;
};

/** The most tests a summary names. */
const NAMED_MAX = 5;

/** Of a red call with several named tests, the ones it did not prove, since its verdict is
    the worst of them: `2 of 5 tests not proven: <id>; <id>`. None for one test, or when
    all are proven. */
const unprovenOf = (
	{ tests }: ReproveResult,
	green: GreenHalf | null,
): string[] => {
	const left = tests.filter(
		(test) =>
			kindOf(test) !== "red" || green?.tests.get(test.id)?.state !== "green",
	);
	if (tests.length < 2 || left.length === 0) return [];
	const more = left.length - NAMED_MAX;
	const ids = left.slice(0, NAMED_MAX).map(({ id }) => id);
	return [
		`${left.length} of ${tests.length} tests not proven: ${ids.join("; ")}${more > 0 ? ` and ${more} more` : ""}`,
	];
};

/** The helper's call, one it rejects thrown as a UsageError; `proof` tells the slice whose
    contract may name test support, `typed` are the words the caller gave, `browserLimit`
    the workers for Playwright. */
const openOf = (
	args: readonly string[],
	{
		proof,
		...at
	}: {
		cwd: string;
		proof: ProofPlace;
		typed: readonly string[];
		browserLimit: BrowserLimit | null;
	},
) => {
	const contractSupport = (commit: string) =>
		namedSupport({ cwd: at.cwd, proof, commit });
	try {
		return openReprove({ args, ...at, contractSupport });
	} catch (error) {
		if (error instanceof ReproveUsageError)
			throw new UsageError(error.message, { detail: error.detail });
		throw error;
	}
};

const OR_NULL = (of: ReturnType<typeof schema.string>) =>
	schema.oneOf(of, schema.null());
const BUCKET = schema.oneOfValues(Object.keys(BUCKETS));
const HALF_STATE = schema.oneOfValues(HALF_STATES);
// `runs` only under a `--repeat` above 1, so one run's data is what it was before; `green`
// and `green_why` never for a refactor pin; `cases_total`, `red_cases`, `unsure_cases` and
// `mixed_why` only for a `mixed` test (table-cases.ts).
const CASES = schema.array(
	schema.object({ id: schema.string(), reason: OR_NULL(schema.string()) }),
);
const TEST = schema.object(
	{
		id: schema.string(),
		bucket: BUCKET,
		reason: OR_NULL(schema.string()),
		cases_total: schema.integer(),
		red_cases: CASES,
		unsure_cases: CASES,
		mixed_why: schema.string(),
		runs: schema.array(BUCKET),
		green: OR_NULL(HALF_STATE),
		green_why: OR_NULL(schema.string()),
	},
	["id", "bucket", "reason"],
);
const LIST = schema.array(schema.string());

const REPEAT = schema.object({
	repeat: schema.integer(),
	outcome: schema.oneOfValues(RUN_OUTCOMES),
	exit: schema.integer(),
	log: schema.string(),
	report: OR_NULL(schema.string()),
	duration_ms: schema.integer(),
});

const GREEN_RUN = schema.object({
	state: HALF_STATE,
	why: OR_NULL(schema.string()),
	outcome: OR_NULL(schema.oneOfValues([...OUTCOMES, "broken"])),
	exit: OR_NULL(schema.integer()),
	log: OR_NULL(schema.string()),
	report: OR_NULL(schema.string()),
});

const FOLLOW_UP = schema.object({
	tests: LIST,
	outcome: schema.oneOfValues([...OUTCOMES, "broken"]),
	exit: schema.oneOf(schema.integer(), schema.null()),
	log: OR_NULL(schema.string()),
	report: OR_NULL(schema.string()),
});

const DATA_PROPERTIES = {
	outcome: schema.oneOfValues(OUTCOMES),
	commit: schema.string(),
	base: schema.string(),
	args: LIST,
	runner: LIST,
	exit: OR_NULL(schema.integer()),
	log: OR_NULL(schema.string()),
	report: OR_NULL(schema.string()),
	copied: LIST,
	support_overlaid: LIST,
	support_notes: LIST,
	tests: schema.array(TEST),
	load_errors: LIST,
	rerun: LIST,
	repeats: schema.array(REPEAT),
	duration_ms: schema.integer(),
	expect: schema.oneOfValues(["red", "green"]),
	green: OR_NULL(GREEN_RUN),
	follow_ups: schema.array(FOLLOW_UP),
	unchanged_red: LIST,
};
// `repeats` and `duration_ms` only under a `--repeat` above 1, `expect` only when given,
// `green` never for a refactor pin, `follow_ups` only when one ran (odin#69),
// `unchanged_red` only when there is one.
const OPTIONAL = new Set([
	"support_notes",
	"unchanged_red",
	"repeats",
	"duration_ms",
	"expect",
	"green",
	"follow_ups",
]);
const DATA_SCHEMA = schema.object(
	DATA_PROPERTIES,
	Object.keys(DATA_PROPERTIES).filter((name) => !OPTIONAL.has(name)),
);

export const reproveRedCommand: Command = {
	name: "reprove-red",
	summary:
		"Prove a slice's red: its tests fail on the base and pass on its commit, each run in a scratch copy.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (all, { cwd }): CommandResult => {
		const { named, given } = namedPlace(all, cwd);
		const { args, context, sliceFile } = withRevisions(given, cwd);
		if (named !== undefined) checkPlace({ cwd, place: named, args });
		const place = named ?? placeFileOf(sliceFile);
		const recorded = placeOf(args, place);
		const result = recordRun({ cwd, place: recorded, usage: USAGE }, () => {
			const at = {
				cwd,
				proof: recorded.proof,
				typed: all,
				// Read once, so that every run of the call gets the same number.
				browserLimit: browserLimit(),
			};
			const { red, green } = openOf(args, at);
			const run = red();
			const plan = followUpsOf(run, (words) => openOf(words, at).red());
			const unwritten = (ids: readonly string[]) =>
				unwrittenTests({ cwd, proof: recorded.proof, commit: run.commit }, ids);
			return {
				result: resultOf({ first: run, plan, runGreen: green }, unwritten),
				facts: {
					base: run.base,
					candidate: run.commit,
					language: run.language,
				},
			};
		});
		return withGuidance(result, {
			...(context === undefined ? {} : { context }),
			next: reproveNext(result, givenRevisions(given)),
		});
	},
};

/** `args` with `--commit` and `--base` worked out when `--commit` is not given, the
    context line telling them, and the slice file they were worked out from. */
const withRevisions = (
	args: readonly string[],
	cwd: string,
): {
	readonly args: readonly string[];
	readonly context?: string;
	readonly sliceFile?: string;
} => {
	// A flag given, even with no value, is the caller's: the helper's parser judges it.
	const base = optionOf(args, "--base");
	const baseFlagOnly = hasOption(args, "--base") && base === undefined;
	if (hasOption(args, "--commit") || baseFlagOnly) return { args };
	const filled = fillContext(cwd, { base }, ["base", "candidate"], {
		candidate: "--commit <rev>",
	});
	const { candidate = "" } = filled.values;
	const words = [
		"--commit",
		candidate,
		...(base === undefined ? ["--base", filled.values.base ?? ""] : []),
	];
	const sliceFile = filled.values["slice-file"];
	return {
		args: [...words, ...args],
		...(filled.context === undefined ? {} : { context: filled.context }),
		...(sliceFile === undefined ? {} : { sliceFile }),
	};
};

/** The `--base` and `--candidate` words for a packet call from the caller's own
    `--base` and `--commit`. */
const givenRevisions = (args: readonly string[]): string[] =>
	(
		[
			["--base", "--base"],
			["--commit", "--candidate"],
		] as const
	).flatMap(([own, packet]) => {
		const value = optionOf(args, own);
		return value === undefined ? [] : [packet, value];
	});

/** The helper's arguments before `--`. */
const ownArgs = (args: readonly string[]): readonly string[] => {
	const end = args.indexOf("--");
	return end === -1 ? args : args.slice(0, end);
};

/** True when the helper's option `name` is given (before `--`), with a value or not. */
const hasOption = (args: readonly string[], name: string): boolean =>
	ownArgs(args).includes(name);

/** The value of the helper's option `name` (before `--`), or undefined. */
const optionOf = (
	args: readonly string[],
	name: string,
): string | undefined => {
	const own = ownArgs(args);
	const at = own.lastIndexOf(name);
	return at === -1 ? undefined : own[at + 1];
};

/** Every value of the helper's option `name` (before `--`). */
const optionsOf = (args: readonly string[], name: string): string[] =>
	ownArgs(args).flatMap((word, at, own) =>
		word === name && own[at + 1] !== undefined ? [own[at + 1] ?? ""] : [],
	);

/** A slice file and the Test Contract a re-proof is recorded under. */
type Place = { readonly file: string; readonly id: string | null };

const placeFileOf = (file: string | undefined): Place | undefined =>
	file === undefined ? undefined : { file, id: sliceIdOf(file) };

const PLACE_FLAGS = new Set(["--slice-file", "--slice"]);

/** The place the caller names with `--slice-file <path>` (and `--slice <id>` for a
    file with several contracts), before `--`, and the arguments without them: the
    helper never sees them. A commit several slices or contracts share is told by them,
    never guessed. */
const namedPlace = (
	all: readonly string[],
	cwd: string,
): { named: Place | undefined; given: readonly string[] } => {
	const end = all.indexOf("--");
	const own = end === -1 ? all : all.slice(0, end);
	const named = optionOf(own, "--slice-file");
	if (named === undefined) {
		if (own.includes("--slice"))
			throw new UsageError("--slice needs --slice-file <path>");
		// No place flag: the words go to the helper's parser unchanged.
		return { named: undefined, given: all };
	}
	const file = resolve(cwd, foundPath(named, cwd));
	const kept = own.filter(
		(word, at) => !PLACE_FLAGS.has(word) && !PLACE_FLAGS.has(own[at - 1] ?? ""),
	);
	const given = end === -1 ? kept : [...kept, ...all.slice(end)];
	const slice = optionOf(own, "--slice");
	const id =
		slice === undefined ? sliceIdOf(file) : contractIn({ file, id: slice });
	return { named: { file, id }, given };
};

/** `id` when it is a Test Contract of `file`, else a usage error naming them. */
const contractIn = ({ file, id }: { file: string; id: string }): string => {
	let ids: string[];
	try {
		ids = contractSections(readFileSync(file, "utf-8")).map((s) => s.id);
	} catch (error) {
		throw new UsageError(
			`--slice-file ${file} cannot be read: ${String(error)}`,
		);
	}
	if (ids.includes(id)) return id;
	throw new UsageError(
		`--slice ${id} is no Test Contract of ${file}: it has ${ids.join(", ") || "none"}`,
	);
};

/** A usage error unless the named slice file is the commit's (proof-log.ts rule). */
const checkPlace = (call: {
	readonly cwd: string;
	readonly place: Place;
	readonly args: readonly string[];
}) => {
	const commit = optionOf(call.args, "--commit") ?? "";
	const problem = placeProblem({
		cwd: call.cwd,
		file: call.place.file,
		contract: call.place.id,
		commit,
	});
	if (problem !== null) throw new UsageError(problem);
};

/** What a re-proof call is about, for the verdict log (verdict-log.ts) and the proof
    record (proof-log.ts): its slice is the slice file named or its revisions were
    worked out from, else the one the commit is (`by-commit`). */
const placeOf = (args: readonly string[], place: Place | undefined) => {
	const expect = optionOf(args, "--expect");
	const proof: ProofPlace = {
		kind: expect === "green" ? "pin" : "red",
		slice: place ?? "by-commit",
		tests: optionsOf(args, "--test"),
		whole: wholeRunOf(args),
	};
	return {
		command: "reprove-red",
		slice: null,
		base: optionOf(args, "--base") ?? null,
		candidate: optionOf(args, "--commit") ?? "",
		expect: expect === "red" || expect === "green" ? expect : null,
		proof,
	} as const;
};

/** What a re-proof ran: its run at the base, the follow-up runs there, and the run on the
    commit, made only when a red waits for it. */
type Runs = {
	readonly first: ReproveResult;
	readonly plan: FollowUpPlan;
	readonly runGreen: Parameters<typeof greenHalfOf>[1];
};

/** The envelope result of one re-proof (see the header); `unwritten` keeps the test ids
    the slice's contract does not name. */
const resultOf = (
	{ first, plan, runGreen }: Runs,
	unwritten: (ids: readonly string[]) => readonly string[],
): CommandResult => {
	const followUps = plan.runs;
	const joined = withFollowUps(first, followUps);
	const result = { ...joined, unchangedRed: unwritten(joined.unchangedRed) };
	const broken = brokenFollowUp(followUps, judge);
	const judgement: Summed = broken
		? { broken }
		: isPin(result)
			? judgePin(result)
			: judge(result);
	if ("broken" in judgement)
		return {
			status: "broken",
			summary: judgement.broken,
			diagnostics: [first, ...followUps.map((f) => f.result)].flatMap((r) =>
				formatReproveRed(r).trimEnd().split("\n"),
			),
		};
	const green = greenHalfOf(result, runGreen);
	const said = green === null ? [] : greenLines(green);
	const { verdict, exitCode } = judgeBoth(judgement, green);
	// The summary says one reason, when the green half is what decided; all are diagnostics.
	const reason = said.slice(
		0,
		judgement.verdict === "changes-required" ? 0 : 1,
	);
	const told = [summaryOf(result), ...reason, ...unprovenOf(result, green)];
	const { summary = told.join("; ") } = judgement;
	// The proof record keeps the summary, so it names the config too.
	const config = result.vitestConfig;
	return {
		status: "ok",
		verdict,
		exitCode,
		summary:
			config === undefined
				? summary
				: `${summary}; ran with --config ${config}`,
		data: dataOf(result, followUps, green),
		diagnostics: [
			...runDiagnostics(result),
			...followUpLines(plan),
			...caseLines(result),
			...said,
			...(green === null ? [] : exitNote(green)),
		],
	};
};
