// green-half.ts: the second half of a red proof. The first half is the run at the base: the
// test fails there, a missing import of what the slice adds counting too. The second is the
// same tests on the slice's own commit, in a clean copy of it, where each has to pass
// (docs/design/both-halves.md). Each test that is red at the base is judged by itself:
//   green    it passed on the commit: every case of a table, and among them the ones that
//            were red at the base (reprove-cases.mjs);
//   fails    it failed there, its file did not load, or the report holds no such test: the
//            proof is changes-required;
//   untold   nothing shows whether it passes (the run did not finish, its report cannot be
//            read, the test was skipped), or the red itself is in doubt: uncertain, never a
//            pass, with one sentence on why and the way on.
// A run that names no test is judged as a whole: green only when its report shows, for each
// test file the slice changed, a test that passed and none that failed or was skipped. A
// file the slice did not change decides nothing there. A test with no red case at the base
// has no second half, and a call where none has one runs nothing on the commit. A table
// whose red cases do not count is asked too, for the developer to judge it: its half never
// makes the verdict better.
//
// The full-suite record (suite-runs.mjs) never stands in for this run: it holds the exit
// code of the suite, not the tests that ran in it.
//
// Importable: greenHalfOf, greenLines, exitNote, greenData, factOf, HALF_STATES, GreenHalf,
// Half.

import { hasRedCase, TO_GO_ON } from "../skills/_shared/reprove-cases.mjs";
import type {
	Bucket,
	GreenRun,
	NamedTest,
	ReproveResult,
} from "../skills/_shared/reprove-red.mjs";
import { isLeftOut } from "./whole-run.ts";

/** Worst first. */
export const HALF_STATES = ["fails", "untold", "green"] as const;

export type Half = {
	readonly state: (typeof HALF_STATES)[number];
	/** Why it is not green, in one sentence; null when it is, but for a table whose red does
	    not count and whose skipped cases are skipped on the commit too (skippedHalf). */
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

/** What happened, out of the why of a half, without the way on. */
export const factOf = (why: string): string => {
	const at = why.lastIndexOf(TO_GO_ON);
	return at === -1 ? why : why.slice(0, at);
};

/** What happened, and the way on. */
type Told = { readonly what: string; readonly way: string };

const whyOf = ({ what, way }: Told): string => `${what}${TO_GO_ON}${way}`;

const GREEN: Half = { state: "green", why: null };
const fails = (what: string, way: string): Half => ({
	state: "fails",
	why: whyOf({ what, way }),
});
const untold = (what: string, way: string): Half => ({
	state: "untold",
	why: whyOf({ what, way }),
});

const DECIDES =
	"where that is not possible on this computer, the developer decides with odin accept --unproven";
/** What a test may lack in a clean copy: only what git holds is there. */
const IN_COMMAND =
	"when it needs an ignored file, a build or a service, make it in the command (-- sh -c '<make it> && <runner> \"$@\"' sh {tests})";
const FIX = `fix the test or the code and commit; ${IN_COMMAND}; ${DECIDES}`;
const MAKE_IT_RUN = `make it run there; ${IN_COMMAND}; ${DECIDES}`;
const RUN_AGAIN = `run it again; ${DECIDES}`;
const DROP_LINK = `drop that --link and install in the command (-- sh -c '<install> && <runner> "$@"' sh {tests}); ${DECIDES}`;

const RED_OUTCOMES: ReadonlySet<string> = new Set(["red", "red (import)"]);

/** True when a red of the base waits for its second half. */
const isAsked = (result: ReproveResult): boolean => {
	if (result.call.expect === "green" || result.outcome === "broken")
		return false;
	return result.tests.length === 0
		? RED_OUTCOMES.has(result.outcome)
		: result.tests.some(hasRedCase);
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

/** The half of every test when the run on the commit says nothing of any, or null. A link
    that is refused at the commit, or that the run changed, is refused again. */
const silentHalf = (side: Side): Half | null => {
	if ("unable" in side)
		return untold(
			`the commit side did not run (${side.unable})`,
			/^(repeat \d\/\d: )?(dependencies changed|linked folder)/.test(
				side.unable,
			)
				? DROP_LINK
				: RUN_AGAIN,
		);
	if (side.outcome !== "broken" || side.loadErrors.length > 0) return null;
	return untold(
		`the run on the commit is broken (${side.broken})`,
		// pytest-stop.mjs says there what is wrong with the name: no second run mends it.
		side.broken?.includes("(pytest: no such test ")
			? "give the call what that says, then prove it again"
			: RUN_AGAIN,
	);
};

const noReport = ({ unread, log }: GreenRun): Half =>
	untold(
		`the run on the commit left no report (${unread})`,
		`read why in ${log}: the runner may have stopped early, or its command does not write its report to {report}; fix that and prove it again; ${DECIDES}`,
	);

/** A test the run on the commit did not reach: a load error stopped the runner, its own
    file's or a conftest's when no named file is the one that failed. */
const unreached = (run: GreenRun): Half => {
	const [error] = run.loadErrors;
	if (error === undefined) return noReport(run);
	const isOther = run.tests.some((t) => t.bucket === "failed-to-load");
	return isOther
		? untold(
				`the runner stopped on the commit before it (${error})`,
				"fix that file, or prove this test in a call of its own",
			)
		: fails(`the runner stopped on the commit before any test (${error})`, FIX);
};

/** The second half of a test, by its bucket on the commit. */
const ON_COMMIT: {
	readonly [B in Bucket]: (test: NamedTest, run: GreenRun) => Half;
} = {
	passed: () => GREEN,
	failed: ({ reason }) =>
		fails(`it fails on the commit too${inBrackets(reason)}`, FIX),
	"failed-import": ({ reason }) =>
		fails(`its file does not load on the commit${inBrackets(reason)}`, FIX),
	"failed-to-load": ({ reason }) =>
		fails(`its file does not load on the commit${inBrackets(reason)}`, FIX),
	flaky: ({ reason }) =>
		fails(
			`it does not pass in every run on the commit${inBrackets(reason)}`,
			FIX,
		),
	mixed: ({ id }, { failing }) =>
		failing.has(id)
			? fails(
					`some of its cases fail on the commit${inBrackets(failing.get(id))}`,
					FIX,
				)
			: untold("some of its cases are skipped on the commit", MAKE_IT_RUN),
	skipped: () => untold("it is skipped on the commit", MAKE_IT_RUN),
	unavailable: (_, run) => unreached(run),
	"not-found": () =>
		fails(
			"the run on the commit holds no such test",
			"check its title in the test file, then prove it again",
		),
};

const NONE: ReadonlySet<string> = new Set();

/** The half of a test `mixed` on the commit only because cases that were skipped at the
    base are skipped there too, with their names, or null. Asked only where the red does not
    count anyway (`split.why`), so that the developer can judge a case this computer never
    runs. */
const skippedHalf = (run: GreenRun, test: NamedTest): Half | null => {
	const { id, split } = test;
	if (split === undefined || split.why === null) return null;
	const skipped = run.skipped.get(id) ?? NONE;
	if (skipped.size === 0 || run.failing.has(id)) return null;
	const isRedSkipped = split.red.some((one) => skipped.has(one.id));
	const isOld = [...skipped].every((one) => split.skipped.includes(one));
	return isOld && !isRedSkipped
		? {
				state: "green",
				why: `skipped on the commit too: ${listed([...skipped])}`,
			}
		: null;
};

/** The second half of the test `based` (its result at the base), from how it did on the
    commit: every case of it has to pass there, and the cases that were red at the base have
    to be among them. */
const halfOn = (run: GreenRun, based: NamedTest): Half => {
	const { id, split } = based;
	const test = run.tests.find((t) => t.id === id) ?? {
		id,
		bucket: "not-found",
	};
	const half = skippedHalf(run, based) ?? ON_COMMIT[test.bucket](test, run);
	if (half.state !== "green") return half;
	const stray = run.strays.get(id);
	if (stray !== undefined)
		return fails(
			`a result that may be a case of it fails on the commit: ${stray}`,
			`when it is another test's, give each test a title of its own; else ${FIX}`,
		);
	const lost = split?.red.find((one) => !run.passed.get(id)?.has(one.id));
	return lost === undefined
		? half
		: fails(
				`its case ${lost.id}, red at the base, is not among the cases that passed on the commit`,
				"give the case the same name on both sides, then prove it again",
			);
};

const SHOWN = 5;

/** The first of `names`, with a count of the rest. */
const listed = (names: readonly string[]): string => {
	const more = names.length - SHOWN;
	return `${names.slice(0, SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/** The test files of the slice that the run of `command` does not show to pass. A file its
    runner cannot run (a Go file beside Vitest) is left to a call of its own
    (whole-run.ts), but for a run that holds no other. */
const unshownIn = (
	{ files }: GreenRun,
	command: readonly string[],
): string[] => {
	const all = [...files];
	const own = all.filter(([path]) => !isLeftOut(path, command));
	return (own.length > 0 ? own : all).flatMap(([path, why]) =>
		why === null ? [] : [`${path} (${why})`],
	);
};

/** The second half of a run of `command` that names no test. An exit 0 says only that
    nothing failed, so it is green only when its report shows every test file the slice
    changed passing. */
const wholeHalf = (run: GreenRun, command: readonly string[]): Half => {
	if (run.outcome === "no-tests")
		return fails(
			"the runner found no test on the commit",
			"check that the command runs {tests}, then prove it again",
		);
	if (run.outcome !== "green") {
		const failed = [...run.failing].map(([id, why]) =>
			why === "" ? id : `${id}: ${why}`,
		);
		const what = listed(failed) || run.loadErrors[0] || `see ${run.log}`;
		return fails(`it fails on the commit too (${what})`, FIX);
	}
	if (run.unread !== null) return noReport(run);
	const unshown = unshownIn(run, command);
	return unshown.length > 0
		? untold(
				`nothing shows that every changed test passes on the commit: ${listed(unshown)}`,
				`name the slice's own tests with --test; ${MAKE_IT_RUN}`,
			)
		: GREEN;
};

/** What puts the red itself in doubt, for the test `id` (null: for the whole run). */
const doubtOf = (
	result: ReproveResult,
	side: Side,
	id: string | null,
): Told | null => {
	const isPartial =
		result.childRecordsIncomplete ||
		("tests" in side && side.childRecordsIncomplete);
	if (isPartial)
		return {
			what: "a child process of Python ended before it told which modules it loaded",
			way: "the developer judges whether it could have loaded the checkout's code, and accepts with odin accept --unproven",
		};
	const isOld =
		id === null
			? result.unchangedRed.length > 0
			: result.unchangedRed.includes(id);
	return isOld
		? {
				what: "the slice left this test unchanged, so its red is not the slice's",
				way: "when it does prove the slice, name its title in a Test line of the contract",
			}
		: null;
};

/** `half`, untold when it is green but the red is in doubt. */
const doubted = (half: Half, doubt: Told | null): Half =>
	half.state === "green" && doubt !== null
		? untold(doubt.what, doubt.way)
		: half;

const worstOf = (halves: readonly Half[]): Half =>
	HALF_STATES.map((state) => halves.find((h) => h.state === state)).find(
		(half) => half !== undefined,
	) ?? GREEN;

const NOT_REACHED = untold(
	"the runner stopped on the base before it",
	"prove it in a call of its own (data.rerun)",
);

/** The half of each named test: one that is red at the base by its run on the commit
    (`onCommit`), one the base's runner never reached untold, any other none. */
const halvesOf = (
	{ tests }: ReproveResult,
	onCommit: (test: NamedTest) => Half,
): Map<string, Half> =>
	new Map(
		tests.flatMap((test): [string, Half][] => {
			if (test.bucket === "unavailable") return [[test.id, NOT_REACHED]];
			return hasRedCase(test) ? [[test.id, onCommit(test)]] : [];
		}),
	);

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
	const silent = silentHalf(side);
	/** The half of the test `test` of the run at the base, or of the whole run (null). */
	const halfOf = (test: NamedTest | null): Half => {
		if (silent !== null || run === null) return silent ?? NOT_REACHED;
		const half =
			test === null ? wholeHalf(run, result.call.command) : halfOn(run, test);
		return doubted(half, doubtOf(result, side, test?.id ?? null));
	};
	const tests = halvesOf(result, halfOf);
	const worst =
		result.tests.length > 0 ? worstOf([...tests.values()]) : halfOf(null);
	return { worst, run, tests };
};

const SAYS = {
	fails: "not green on the commit",
	untold: "cannot tell both halves",
} as const;

/** A line when named tests passed on the commit and none failed, but the runner did not end
    with 0 there: another test, or the runner itself, went wrong. */
export const exitNote = ({ worst, run, tests }: GreenHalf): string[] =>
	run !== null && tests.size > 0 && worst.state === "green" && run.exit !== 0
		? [
				`the named tests passed on the commit, but the runner ended with exit ${run.exit} there: see ${run.log}`,
			]
		: [];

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
