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
// A unit that fails on the base but that the commit side skipped, never found, or ran
// with mixed cases is broken with that named (`commit side: <unit> skipped`), never as
// failing on both sides. A commit side that cannot run (the runner cannot start or times
// out, its import guard says broken, its report says its run is broken or its promised
// report is missing or unreadable), or a base run whose import guard or report says
// broken, makes the shadow `broken: <side> side: <why>` with no units; a call that ran
// nothing is `unknown: no runner tests`: it never agrees silently
// (degrade-distinguishes-broken).
//
// The shadow is on under `--shadow two-sided`, or, without the flag, when
// `.odin/config.json` says `reprove.shadow: "two-sided"` (never for a refactor pin):
// each run's shadow records its `source` (`flag` or `config`), and a `shadow:` line from
// the config ends `(from config)` (shadowSetting).
//
// Importable: shadowSetting, shadowOf (one run's shadow), NO_RUN_SHADOW, shadowLines (a result's `shadow:` and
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

/** The commit side's state of a load-failing `file`: `fails` (it still cannot load, or a
    test of it failed), `passes`, or what the commit side did instead (`not found`: no
    record of it; `skipped`: every test skipped). */
const fileCommitState = (records, file, context) => {
	if (loadFilesOf(records, context).includes(file)) return "fails";
	const own = fileRecords(records, file, context.python);
	if (own.length === 0) return "not found";
	if (own.some((r) => r.failed)) return "fails";
	return own.every((r) => r.skipped) ? "skipped" : "passes";
};

/** The commit side's state of a named test, from its bucket there: `passes`, `fails`
    (failed or failed to load), or what the commit side did instead (`skipped`, `not
    found`, `mixed`). */
const COMMIT_STATE = {
	passed: "passes",
	failed: "fails",
	"failed-to-load": "fails",
	"not-found": "not found",
};

const namedCommitState = (records, test) => {
	const { bucket } = bucketOf(records, test);
	return COMMIT_STATE[bucket] ?? bucket;
};

/** A unit's verdict from its base state and its commit state: `red`, `broken` (failing
    on both sides, or, with `why`, the commit side doing something else), or
    `passes-on-base` / `unknown` from the base alone. */
const unitOf = (unit, today, baseState, commitState) => {
	const judged = (twoSided, why) =>
		why === undefined
			? { unit, today, twoSided }
			: { unit, today, twoSided, why };
	if (baseState === "passes") return judged("passes-on-base");
	if (baseState !== "fails") return judged("unknown");
	if (commitState === "passes") return judged("red");
	if (commitState === "fails") return judged("broken");
	return judged("broken", `commit side: ${unit} ${commitState}`);
};

/** The base state of a named test: its bucket in the base report, or, with no
    readable report, failing when the base exited non-zero. */
const namedBaseState = (base, test) => {
	if (base.records === undefined) return base.code === 0 ? "unknown" : "fails";
	return BASE_STATE[bucketOf(base.records, test).bucket] ?? "unknown";
};

/** The named test units. */
const namedUnits = ({ base, commit, today, named }) =>
	named.map((test, at) =>
		unitOf(
			test.id,
			TODAY_BUCKET[today.tests[at]?.bucket] ?? "broken",
			namedBaseState(base, test),
			commit.records === undefined
				? "not found"
				: namedCommitState(commit.records, test),
		),
	);

/** True when today's judgement made the load of `file` red. */
const todayLoadRed = (loads, file, python) =>
	python ? loads.importRed !== undefined : (loads.redFiles?.has(file) ?? false);

/** The load-failing file units of the base run. */
const loadUnits = ({ base, commit, loads, context }) =>
	loadFilesOf(base.records ?? [], context).map((file) =>
		unitOf(
			context.python ? pathOfModule(file) : file,
			todayLoadRed(loads, file, context.python) ? "red" : "broken",
			"fails",
			commit.records === undefined
				? "not found"
				: fileCommitState(commit.records, file, context),
		),
	);

/** The whole run as one unit, by exit codes (pytest's no-tests exit is unknown). */
const wholeRunUnit = ({ base, commit, today, context }) => {
	const noTests = context.python && base.code === PYTEST_NO_TESTS;
	const baseState = base.code === 0 ? "passes" : noTests ? "none" : "fails";
	return unitOf(
		"(whole run)",
		TODAY_OUTCOME[today.outcome] ?? "broken",
		baseState,
		commit.code === 0 ? "passes" : "fails",
	);
};

/** Why a side cannot be judged, or undefined: its guard's broken line, its report
    saying its run is broken (a Jest run error, a Playwright run that ran no test), or
    its promised report missing or unreadable (`promisesReport`). */
const sideBroken = (side, promisesReport) => {
	if (side.verdict !== undefined) return side.verdict.replace(BROKEN_RUN, "");
	if (side.reportBroken !== undefined) return side.reportBroken;
	if (promisesReport && side.records === undefined)
		return side.reportLine.replace(/^report: /, "report ");
	return undefined;
};

/** The shadow of units: their worst verdict; a broken one says why, the units failing
    on both sides first, then each unit the commit side did something else with. */
const verdictOf = (units) => {
	const verdict = RANK.find((rank) => units.some((u) => u.twoSided === rank));
	if (verdict !== "broken") return { verdict };
	const broken = units.filter((u) => u.twoSided === "broken");
	const both = broken.filter((u) => u.why === undefined).map((u) => u.unit);
	const whys = [
		...(both.length > 0 ? [`fails on both sides: ${both.join(", ")}`] : []),
		...broken.flatMap((u) => (u.why === undefined ? [] : [u.why])),
	];
	return { verdict, broken: whys.join("; ") };
};

/** A shadow that cannot judge: broken, why, no units. */
const brokenShadow = (why, commit) => ({
	verdict: "broken",
	broken: why,
	...commit,
	units: [],
});

/** The commit side's run (`runCommit()`: `{ code, verdict, log, records, reportLine,
    reportBroken }`,
    throwing when the runner cannot run), or `{ broken }`. */
const commitSideOf = (runCommit) => {
	try {
		return runCommit();
	} catch (error) {
		return { broken: String(error?.message ?? error).split("\n")[0] };
	}
};

/** One run's shadow: `{ verdict, broken?, commitExit?, commitLog?, units }`. `base` is
    the base side (`{ code, verdict, records, reportLine, reportBroken }`), `today` the base run's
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
	const baseWhy = base.verdict?.replace(BROKEN_RUN, "") ?? base.reportBroken;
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

/** Whether and why a call is shadowed: `{ mode, source }` from its `--shadow` flag
    (`source` flag), else from `.odin/config.json`'s `reprove.shadow` (`source` config)
    unless the call is a refactor pin (`--expect green`), else undefined (no shadow). */
export const shadowSetting = (call, config) => {
	if (call.shadow !== undefined) return { mode: call.shadow, source: "flag" };
	const configured = config.reprove.shadow;
	if (configured === null || call.expect === "green") return undefined;
	return { mode: configured, source: "config" };
};

/** The shadow of a call that ran nothing (the slice changed no runner test): unknown,
    saying so, never an empty shadow. */
export const NO_RUN_SHADOW = Object.freeze({
	verdict: "unknown",
	reason: "no runner tests",
	units: [],
});

/** A shadow's verdict as its line says it: with its why (`broken`) or reason. */
const verdictText = ({ verdict, broken, reason }) => {
	const why = verdict === "broken" ? broken : reason;
	return why === undefined ? verdict : `${verdict}: ${why}`;
};

/** A result's `shadow:` lines, one per run (tagged `repeat <i>/<n>: ` when a `--repeat`
    above 1 ran), each followed by a `shadow-disagree:` line per unit whose verdicts
    differ; none without `--shadow`. */
export const shadowLines = (result) => {
	const n = result.call.repeat ?? 1;
	const tagged = (result.repeats?.length ?? 0) > 0;
	return (result.shadow ?? []).flatMap((shadow, at) => {
		const tag = tagged ? `repeat ${at + 1}/${n}: ` : "";
		const verdict = verdictText(shadow);
		const from = shadow.source === "config" ? " (from config)" : "";
		return [
			`shadow: ${tag}two-sided ${verdict}${from}`,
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
					reason: shadow.reason ?? null,
					source: shadow.source,
					commit_exit: shadow.commitExit ?? null,
					commit_log: shadow.commitLog ?? null,
					units: shadow.units.map(({ unit, today, twoSided }) => ({
						unit,
						today,
						two_sided: twoSided,
					})),
				})),
			};
