// green-half.ts: the second half of a red proof. The first half is the run at the base: the
// test fails there, a missing import of what the slice adds counting too. The second is the
// same tests on the slice's own commit, in a clean copy of it, where each has to pass
// (docs/design/both-halves.md). Each test that is red at the base is judged by itself:
//   green    it passed on the commit;
//   fails    it failed there, its file did not load, or the report holds no such test: the
//            proof is changes-required;
//   untold   nothing shows whether it passes (the run did not finish, its report cannot be
//            read, the test was skipped), or the red itself is in doubt: uncertain, never a
//            pass, with one sentence on why and the way on.
// A run that names no test is judged the same way as a whole. A test that is not red at the
// base has no second half, and a call where none is runs nothing on the commit.
//
// The full-suite record (suite-runs.mjs) never stands in for this run: it holds the exit
// code of the suite, not the tests that ran in it.
//
// Importable: greenHalfOf, greenLines, greenData, HALF_STATES, GreenHalf, Half.

import type {
	Bucket,
	GreenRun,
	NamedTest,
	ReproveResult,
} from "../skills/_shared/reprove-red.mjs";

/** Worst first. */
export const HALF_STATES = ["fails", "untold", "green"] as const;

export type Half = {
	readonly state: (typeof HALF_STATES)[number];
	/** Why it is not green, in one sentence; null when it is. */
	readonly why: string | null;
};

/** The green half of a re-proof: the worst of its halves, the run on the commit (null when
    it could not be made), and the half of each test that has one. */
export type GreenHalf = {
	readonly worst: Half;
	readonly run: GreenRun | null;
	readonly tests: ReadonlyMap<string, Half>;
};

/** The run on the commit, or why it could not be made. */
type Side = GreenRun | { readonly unable: string };

const GREEN: Half = { state: "green", why: null };
const fails = (why: string): Half => ({ state: "fails", why });
const untold = (why: string): Half => ({ state: "untold", why });

const DECIDES =
	"where it cannot pass on this computer, the developer decides with odin accept --unproven";
const RUN_AGAIN = `run it again, or, ${DECIDES}`;

const RED_BUCKETS: ReadonlySet<string> = new Set(["failed", "failed-import"]);

const isRed = ({ bucket }: NamedTest): boolean => RED_BUCKETS.has(bucket);

const RED_OUTCOMES: ReadonlySet<string> = new Set(["red", "red (import)"]);

/** True when a red of the base waits for its second half. */
const isAsked = (result: ReproveResult): boolean => {
	if (result.call.expect === "green" || result.outcome === "broken")
		return false;
	return result.tests.length === 0
		? RED_OUTCOMES.has(result.outcome)
		: result.tests.some(isRed);
};

const messageOf = (error: unknown): string =>
	String(error instanceof Error ? error.message : error).split("\n")[0] ?? "";

const sideOf = (runGreen: () => GreenRun): Side => {
	try {
		return runGreen();
	} catch (error) {
		return { unable: messageOf(error) };
	}
};

/** `text` in brackets, nothing for none. */
const inBrackets = (text: string | undefined): string =>
	text ? ` (${text})` : "";

/** Why the run on the commit says nothing of any test, or null. */
const silentWhy = (side: Side): string | null => {
	if ("unable" in side)
		return `the commit side did not run (${side.unable}); ${RUN_AGAIN}`;
	if (side.outcome !== "broken" || side.loadErrors.length > 0) return null;
	return `the run on the commit is broken (${side.broken}); ${RUN_AGAIN}`;
};

/** A test the run on the commit did not reach: a load error stopped the runner, its own
    file's or a conftest's when no named file is the one that failed. */
const unreached = (run: GreenRun): Half => {
	const [error] = run.loadErrors;
	if (error === undefined)
		return untold(
			`the run on the commit left no report (${run.report}); ${RUN_AGAIN}`,
		);
	const isOther = run.tests.some((t) => t.bucket === "failed-to-load");
	return isOther
		? untold(
				`the runner stopped on the commit before it (${error}); fix that file, or prove this test in a call of its own`,
			)
		: fails(`the runner stopped on the commit before any test (${error})`);
};

/** The second half of a test, by its bucket on the commit. */
const ON_COMMIT: {
	readonly [B in Bucket]: (test: NamedTest, run: GreenRun) => Half;
} = {
	passed: () => GREEN,
	failed: ({ reason }) =>
		fails(`it fails on the commit too${inBrackets(reason)}`),
	"failed-import": ({ reason }) =>
		fails(`its file does not load on the commit${inBrackets(reason)}`),
	"failed-to-load": ({ reason }) =>
		fails(`its file does not load on the commit${inBrackets(reason)}`),
	flaky: ({ reason }) =>
		fails(`it does not pass in every run on the commit${inBrackets(reason)}`),
	mixed: ({ id }, run) =>
		run.failing.includes(id)
			? fails("some of its cases fail on the commit")
			: untold(`some of its cases are skipped on the commit, and ${DECIDES}`),
	skipped: () =>
		untold(
			`it is skipped on the commit, so nothing shows that it passes; ${DECIDES}`,
		),
	unavailable: (_, run) => unreached(run),
	"not-found": () =>
		fails("the run on the commit holds no such test: check its title"),
};

/** The second half of the test `id`, from how it did on the commit. */
const halfOn = (run: GreenRun, id: string): Half => {
	const test = run.tests.find((t) => t.id === id) ?? {
		id,
		bucket: "not-found",
	};
	return ON_COMMIT[test.bucket](test, run);
};

const SHOWN = 5;

/** The second half of a run that names no test. */
const wholeHalf = (run: GreenRun): Half => {
	if (run.outcome === "no-tests")
		return fails("the runner found no test on the commit");
	if (run.outcome !== "green") {
		const { failing } = run;
		const more =
			failing.length > SHOWN ? ` and ${failing.length - SHOWN} more` : "";
		const names = `${failing.slice(0, SHOWN).join(", ")}${more}`;
		return fails(
			`it fails on the commit too (${names || run.loadErrors[0] || `see ${run.log}`})`,
		);
	}
	return run.nonePassed
		? untold(
				`no test passed on the commit, so nothing shows that the slice works; ${DECIDES}`,
			)
		: GREEN;
};

/** What puts the red itself in doubt, for the test `id` (null: for the whole run). */
const doubtOf = (
	result: ReproveResult,
	side: Side,
	id: string | null,
): string | null => {
	const isPartial =
		result.childRecordsIncomplete ||
		("tests" in side && side.childRecordsIncomplete);
	if (isPartial)
		return "a child process of Python ended before it told which modules it loaded; the developer judges whether it could have loaded the checkout's code";
	const isOld =
		id === null
			? result.unchangedRed.length > 0
			: result.unchangedRed.includes(id);
	return isOld
		? "the slice left this test unchanged, so its red is not the slice's; when it does prove the slice, name its title in a Test line of the contract"
		: null;
};

/** `half`, untold when it is green but the red is in doubt. */
const doubted = (half: Half, doubt: string | null): Half =>
	half.state === "green" && doubt !== null ? untold(doubt) : half;

const worstOf = (halves: readonly Half[]): Half =>
	HALF_STATES.map((state) => halves.find((h) => h.state === state)).find(
		(half) => half !== undefined,
	) ?? GREEN;

/** The half of each named test: one that is red at the base by its run on the commit, one
    the base's runner never reached untold, any other none. */
const halvesOf = (result: ReproveResult, side: Side): Map<string, Half> => {
	const silent = silentWhy(side);
	return new Map(
		result.tests.flatMap((test): [string, Half][] => {
			const { id } = test;
			if (test.bucket === "unavailable")
				return [
					[
						id,
						untold(
							"the runner stopped on the base before it; prove it in a call of its own (data.rerun)",
						),
					],
				];
			if (!isRed(test)) return [];
			if (silent !== null || "unable" in side)
				return [[id, untold(silent ?? "")]];
			return [[id, doubted(halfOn(side, id), doubtOf(result, side, id))]];
		}),
	);
};

/** The green half of `result`, the re-proof at the base with its follow-up runs joined
    (reprove-follow-up.ts); `runGreen` runs its tests on the commit. Null when no red waits
    for one, and then nothing runs. */
export const greenHalfOf = (
	result: ReproveResult,
	runGreen: () => GreenRun,
): GreenHalf | null => {
	if (!isAsked(result)) return null;
	const side = sideOf(runGreen);
	const run = "unable" in side ? null : side;
	const silent = silentWhy(side);
	if (result.tests.length > 0) {
		const tests = halvesOf(result, side);
		return { worst: worstOf([...tests.values()]), run, tests };
	}
	const worst =
		run === null || silent !== null
			? untold(silent ?? "")
			: doubted(wholeHalf(run), doubtOf(result, side, null));
	return { worst, run, tests: new Map() };
};

const SAYS = {
	fails: "not green on the commit",
	untold: "cannot tell both halves",
} as const;

/** One line per reason a half is not green, naming its tests, the failed ones first. */
export const greenLines = ({ worst, tests }: GreenHalf): string[] => {
	const all: [string, Half][] =
		tests.size > 0 ? [...tests] : [["the whole run", worst]];
	return (["fails", "untold"] as const).flatMap((state) => {
		const some = all.filter(([, half]) => half.state === state);
		return [...Map.groupBy(some, ([, half]) => half.why)].map(
			([why, named]) =>
				`${SAYS[state]}: ${named.map(([id]) => id).join(", ")}: ${why}`,
		);
	});
};

/** `data.green`: the worst half, and the run on the commit. */
export const greenData = (half: GreenHalf | null) =>
	half === null
		? null
		: {
				state: half.worst.state,
				why: half.worst.why,
				outcome: half.run?.outcome ?? null,
				exit: half.run?.exit ?? null,
				log: half.run?.log ?? null,
				report: half.run?.report ?? null,
			};
