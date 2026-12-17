// reprove-shadow.mjs — `--shadow two-sided`, a second judgement of a reprove-red run
// that reads no error text, recorded beside today's verdict and never replacing it.
// Today's import red reads the runner's error text (import-red.mjs, js-import-red.mjs,
// keyword-red.mjs); the shadow instead runs the same command on the slice commit itself
// (a fresh scratch copy of the commit, the same runner machinery) and compares the sides.
//
// Its units: each named test; each file whose load failed on the base (a pytest
// collection error record, or a JS load record, jsLoadRecords); and the whole run when
// there is neither. Each unit's two-sided verdict:
//   - `red`: it fails (or fails to load) on the base and passes on the commit;
//   - `broken`: it fails on both sides;
//   - `passes-on-base`: it passes (or is skipped) on the base;
//   - `unknown`: the base never ran it (not found, mixed cases, pytest found no tests).
// A base run with no readable report counts as failing when it exited non-zero.
// Today's verdict per unit, in the same words: a named test's bucket (`failed` and
// `failed-import` red, `passed` and `skipped` passes-on-base, `unavailable` unknown, any
// other broken); a load file red when today's judgement made it red; the whole run from
// its outcome.
//
// The run's shadow verdict is its units' worst: broken > unknown > passes-on-base > red.
// A commit side that cannot run (the runner cannot start or times out, its import guard
// says broken, its promised report is missing or unreadable), or a base run whose
// import guard says broken, makes the shadow `broken: <side> side: <why>` with no units:
// it never agrees silently (degrade-distinguishes-broken).
//
// Importable: shadowOf (one run's shadow), shadowLines (a result's `shadow:` and
// `shadow-disagree:` lines), shadowData (the `shadow` key of `odin reprove-red`'s data).

import { jsLoadRecords } from "./js-import-red.mjs";
import { bucketOf } from "./reprove-junit.mjs";

const RANK = ["broken", "unknown", "passes-on-base", "red"];
const PYTEST_NO_TESTS = 5;
const BROKEN_RUN = "result: broken: ";

/** Today's words for a named test's bucket. */
const TODAY_BUCKET = {
	failed: "red",
	"failed-import": "red",
	passed: "passes-on-base",
	skipped: "passes-on-base",
	unavailable: "unknown",
};

/** Today's words for a whole run's outcome. */
const TODAY_OUTCOME = {
	red: "red",
	"red (import)": "red",
	green: "passes-on-base",
	"no-tests": "unknown",
};

/** The base's state of a unit, from its bucket-like reading. */
const BASE_STATE = {
	failed: "fails",
	"failed-to-load": "fails",
	passed: "passes",
	skipped: "passes",
};

/** A pytest module's dotted name as a path: `tests.test_x` -> `tests/test_x.py`. */
const pathOfModule = (dotted) => `${dotted.replaceAll(".", "/")}.py`;

/** The files whose load failed in `records`: pytest's collection error records (their
    dotted module names) in a Python run, else the JS load records' files. */
const loadFilesOf = (records, { python, selected }) =>
	python
		? records.filter((r) => r.fault && r.classname === "").map((r) => r.name)
		: jsLoadRecords(records, new Set(selected)).map((r) => r.classname);

/** The test records of `file` (not its load record). */
const fileRecords = (records, file, python) =>
	records.filter((r) =>
		python
			? r.classname === file || r.classname.startsWith(`${file}.`)
			: r.classname === file && r.name !== file && r.load !== true,
	);

/** True when `file` loaded in `records` and its tests ran with none failing. */
const filePasses = (records, file, context) => {
	if (loadFilesOf(records, context).includes(file)) return false;
	const own = fileRecords(records, file, context.python);
	return own.some((r) => !r.skipped) && own.every((r) => !r.failed);
};

/** The verdict of a unit from its base state and whether it passes on the commit. */
const unitVerdict = (baseState, commitPasses) => {
	if (baseState === "passes") return "passes-on-base";
	if (baseState !== "fails") return "unknown";
	return commitPasses ? "red" : "broken";
};

/** The base state of a named test: its bucket in the base report, or, with no
    readable report, failing when the base exited non-zero. */
const namedBaseState = (base, test) => {
	if (base.records === undefined) return base.code === 0 ? "unknown" : "fails";
	return BASE_STATE[bucketOf(base.records, test).bucket] ?? "unknown";
};

/** The named test units. */
const namedUnits = ({ base, commit, today, named }) =>
	named.map((test, at) => ({
		unit: test.id,
		today: TODAY_BUCKET[today.tests[at]?.bucket] ?? "broken",
		twoSided: unitVerdict(
			namedBaseState(base, test),
			commit.records !== undefined &&
				bucketOf(commit.records, test).bucket === "passed",
		),
	}));

/** True when today's judgement made the load of `file` red. */
const todayLoadRed = (loads, file, python) =>
	python ? loads.importRed !== undefined : (loads.redFiles?.has(file) ?? false);

/** The load-failing file units of the base run. */
const loadUnits = ({ base, commit, loads, context }) =>
	loadFilesOf(base.records ?? [], context).map((file) => ({
		unit: context.python ? pathOfModule(file) : file,
		today: todayLoadRed(loads, file, context.python) ? "red" : "broken",
		twoSided: unitVerdict(
			"fails",
			commit.records !== undefined && filePasses(commit.records, file, context),
		),
	}));

/** The whole run as one unit, by exit codes (pytest's no-tests exit is unknown). */
const wholeRunUnit = ({ base, commit, today, context }) => {
	const noTests = context.python && base.code === PYTEST_NO_TESTS;
	const baseState = base.code === 0 ? "passes" : noTests ? "none" : "fails";
	return {
		unit: "(whole run)",
		today: TODAY_OUTCOME[today.outcome] ?? "broken",
		twoSided: unitVerdict(baseState, commit.code === 0),
	};
};

/** Why a side cannot be judged, or undefined: its guard's broken line, or its promised
    report missing or unreadable. */
const sideBroken = (side, promisesReport) => {
	if (side.verdict !== undefined) return side.verdict.replace(BROKEN_RUN, "");
	if (promisesReport && side.records === undefined)
		return side.reportLine.replace(/^report: /, "report ");
	return undefined;
};

/** The shadow of units: their worst verdict, a broken one naming its units. */
const verdictOf = (units) => {
	const verdict = RANK.find((rank) => units.some((u) => u.twoSided === rank));
	if (verdict !== "broken") return { verdict };
	const failing = units.filter((u) => u.twoSided === "broken");
	return {
		verdict,
		broken: `fails on both sides: ${failing.map((u) => u.unit).join(", ")}`,
	};
};

/** A shadow that cannot judge: broken, why, no units. */
const brokenShadow = (why, commit) => ({
	verdict: "broken",
	broken: why,
	...commit,
	units: [],
});

/** The commit side's run (`runCommit()`: `{ code, verdict, log, records, reportLine }`,
    throwing when the runner cannot run), or `{ broken }`. */
const commitSideOf = (runCommit) => {
	try {
		return runCommit();
	} catch (error) {
		return { broken: String(error?.message ?? error).split("\n")[0] };
	}
};

/** One run's shadow: `{ verdict, broken?, commitExit?, commitLog?, units }`. `base` is
    the base side (`{ code, verdict, records, reportLine }`), `today` the base run's
    result, `loads` today's judged loads (`importRed`, `redFiles`), `runCommit` runs the
    commit side, `run` the base run (its named tests, selection, language and whether
    it promised a report). */
export const shadowOf = ({
	base,
	today,
	loads,
	runCommit,
	run: { named, selected, python, promisesReport },
}) => {
	const baseWhy = base.verdict?.replace(BROKEN_RUN, "");
	if (baseWhy !== undefined) return brokenShadow(`base side: ${baseWhy}`, {});
	const commit = commitSideOf(runCommit);
	if (commit.broken !== undefined)
		return brokenShadow(`commit side: ${commit.broken}`, {});
	const ran = { commitExit: commit.code, commitLog: commit.log };
	const commitWhy = sideBroken(commit, promisesReport);
	if (commitWhy !== undefined)
		return brokenShadow(`commit side: ${commitWhy}`, ran);
	const context = { python, selected };
	const sides = { base, commit, today, loads, named, context };
	const found = [...namedUnits(sides), ...loadUnits(sides)];
	const units = found.length > 0 ? found : [wholeRunUnit(sides)];
	return { ...verdictOf(units), ...ran, units };
};

/** A result's `shadow:` lines, one per run (tagged `repeat <i>/<n>: ` under a
    `--repeat` above 1), each followed by a `shadow-disagree:` line per unit whose
    verdicts differ; none without `--shadow`. */
export const shadowLines = (result) => {
	const n = result.call.repeat ?? 1;
	return (result.shadow ?? []).flatMap((shadow, at) => {
		const tag = n > 1 ? `repeat ${at + 1}/${n}: ` : "";
		const verdict =
			shadow.verdict === "broken" ? `broken: ${shadow.broken}` : shadow.verdict;
		return [
			`shadow: ${tag}two-sided ${verdict}`,
			...shadow.units
				.filter(({ today, twoSided }) => today !== twoSided)
				.map(
					({ unit, today, twoSided }) =>
						`shadow-disagree: ${tag}${unit} today=${today} two-sided=${twoSided}`,
				),
		];
	});
};

/** The `shadow` key of `odin reprove-red`'s data: present only under `--shadow`. */
export const shadowData = (result) =>
	result.shadow === undefined
		? {}
		: {
				shadow: result.shadow.map((shadow) => ({
					verdict: shadow.verdict,
					broken: shadow.broken ?? null,
					commit_exit: shadow.commitExit ?? null,
					commit_log: shadow.commitLog ?? null,
					units: shadow.units.map(({ unit, today, twoSided }) => ({
						unit,
						today,
						two_sided: twoSided,
					})),
				})),
			};
