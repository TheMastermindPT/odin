// reprove-repeat.mjs — `--repeat <n>`, reprove-red's flaky-red check (W3a). A re-proof
// runs n times (1 to 5); each run is reprove-red's own (a fresh scratch copy and, in a
// Python run, a fresh import-guard folder, both removed after it), with its own log and
// report (`<stem>.r<i>.log`, `<stem>.r<i>.report`). One run (`--repeat 1`, or no flag)
// is exactly the run before the flag existed.
//
// The first broken run stops the loop: a broken call (a timeout, a runner that cannot
// start) throws with `repeat <i>/<n>: ` before its reason; a broken run line, or a red
// run whose promised report is missing or unreadable, makes the whole result broken
// with that tag. A run that passed or went green never stops it.
//
// Each named test's buckets across the runs combine, first match winning: all the same
// -> that bucket (the last run's reason); all red (`failed` or `failed-import`) ->
// `failed`; red mixed with `unavailable` only -> `unavailable`; anything else -> `flaky`,
// its reason counting the red runs (`red in 1/2 runs: failed, passed`), or saying none
// was red (`inconsistent across 2 runs (0/2 red): passed, skipped`). A test `mixed` in
// every run keeps its red cases when they are the same in each, else it is `flaky`. The
// outcome is
// `failed-to-load` when any run's is (odin#1: never `flaky`, never a red), else `flaky`
// when a test is, else the runs' outcomes combined: all the same -> that one;
// all red -> `red`, kept `red (import)` when the combined tests are red or `unavailable`
// only, some `unavailable` (so a run where pytest stopped collecting stays uncertain and
// never reads as a red run with an unreadable report); anything else -> `flaky`.
// Every run's `load-error:` and `diagnostic:` lines are kept, tagged `repeat <i>/<n>: `,
// `childRecordsIncomplete` is set when any run's is (odin#22), and `unchangedRed` holds
// every run's.

import { hasRedCase } from "./reprove-cases.mjs";

const RED = new Set(["failed", "failed-import"]);
const RED_OUTCOMES = new Set(["red", "red (import)"]);

/** A `--repeat` value as a whole number from 1 to 5; undefined for any other text. */
export const repeatCount = (value) =>
	/^[1-5]$/.test(value) ? Number(value) : undefined;

const tagOf = (i, n) => `repeat ${i}/${n}: `;

const msSince = (started) => Math.round(performance.now() - started);

/** Why one run is broken, or undefined: its broken run line, or a red run whose
    promised report is missing or unreadable, so its named tests are `unavailable`. */
const brokenWhy = (result) => {
	if (result.outcome === "broken") return result.broken;
	const unreadable =
		result.report === "missing" || result.report?.startsWith("broken: ");
	const unavailable = result.tests.some(
		({ bucket }) => bucket === "unavailable",
	);
	return result.outcome === "red" && unreadable && unavailable
		? `report ${result.report}: named tests unavailable in a red run`
		: undefined;
};

/** Run `i` of `n` (`runOnce` with its file tag `.r<i>`) as `{ result, durationMs }`; a
    broken call throws with the run's tag before its reason. */
const timedRun = (runOnce, i, n) => {
	const started = performance.now();
	try {
		return { result: runOnce(`.r${i}`), durationMs: msSince(started) };
	} catch (error) {
		throw new Error(`${tagOf(i, n)}${String(error?.message ?? error)}`, {
			cause: error,
		});
	}
};

/** The red-in-every-run reason: both forms, then the first run's own failure line
    (when one exists), so the real failure text survives the combination. */
const allRedReason = (n, list, reasons) => {
	const first = reasons.find((reason) => reason);
	const forms = `red in ${n}/${n} runs (${list})`;
	return first === undefined ? forms : `${forms}: ${first}`;
};

/** One named test's bucket and reason from its results across the runs (see the header);
    `reason` is the last run's when every run agrees. */
const combinedBucket = (runs) => {
	const buckets = runs.map(({ bucket }) => bucket);
	const reasons = runs.map((run) => run.reason);
	const n = buckets.length;
	const red = buckets.filter((bucket) => RED.has(bucket)).length;
	const list = buckets.join(", ");
	if (new Set(buckets).size === 1)
		return { bucket: buckets[0], reason: reasons.at(-1) };
	if (red === n)
		return { bucket: "failed", reason: allRedReason(n, list, reasons) };
	if (buckets.every((bucket) => RED.has(bucket) || bucket === "unavailable")) {
		return {
			bucket: "unavailable",
			reason: `unavailable in ${n - red}/${n} runs: ${list}`,
		};
	}
	return { bucket: "flaky", reason: flakyReason(runs, list) };
};

/** Why a test whose runs disagree is flaky, a run where only some of its cases failed
    counting as a red one. */
const flakyReason = (runs, list) => {
	const n = runs.length;
	const red = runs.filter(hasRedCase).length;
	if (red === n) return `not every case red in each of ${n} runs: ${list}`;
	if (red > 0) return `red in ${red}/${n} runs: ${list}`;
	// On the commit nothing says which cases of a mixed test failed.
	const isTold = runs.every(({ bucket, split }) => bucket !== "mixed" || split);
	return `inconsistent across ${n} runs${isTold ? ` (0/${n} red)` : ""}: ${list}`;
};

/** The failed cases of a `mixed` test in one run, as one text. */
const failedCases = ({ split }) =>
	[...(split?.red ?? []), ...(split?.unsure ?? [])]
		.map(({ id }) => id)
		.sort()
		.join(", ");

/** A test `mixed` in every run (reprove-cases.mjs): the same failed cases in each keep it
    as it is, its red not counting when it does not in some run; other ones in some run make
    it `flaky`. */
const combinedCases = (runs) => {
	const failed = runs.map(failedCases);
	const { split } = runs.find((run) => run.split?.why) ?? runs.at(-1);
	return new Set(failed).size === 1
		? { bucket: "mixed", split }
		: {
				bucket: "flaky",
				reason: `other cases were red in each of ${runs.length} runs: ${failed.map((ids) => ids || "none").join(" | ")}`,
			};
};

/** The named tests combined across the runs, each with its buckets in `runs`. */
const combinedTests = (perRun) =>
	perRun[0].map(({ id }, at) => {
		const runs = perRun.map((tests) => tests[at]);
		const buckets = runs.map(({ bucket }) => bucket);
		const { bucket, reason, split } = buckets.every((b) => b === "mixed")
			? combinedCases(runs)
			: combinedBucket(runs);
		return {
			id,
			bucket,
			...(reason === undefined ? {} : { reason }),
			...(split === undefined ? {} : { split }),
			runs: buckets,
		};
	});

/** True when the combined tests are red or `unavailable` only, some `unavailable`. */
const keepsImportRed = (tests) =>
	tests.some(({ bucket }) => bucket === "unavailable") &&
	tests.every(({ bucket }) => RED.has(bucket) || bucket === "unavailable");

/** The outcome of runs none of which is broken (see the header). */
const runsOutcome = (outcomes, tests) => {
	if (outcomes.includes("failed-to-load")) return "failed-to-load";
	if (tests.some(({ bucket }) => bucket === "flaky")) return "flaky";
	if (new Set(outcomes).size === 1) return outcomes[0];
	if (!outcomes.every((outcome) => RED_OUTCOMES.has(outcome))) return "flaky";
	return keepsImportRed(tests) ? "red (import)" : "red";
};

/** One run's `{ repeat, outcome, broken?, exit, log, report, durationMs }`. */
const repeatOf = ({ result, durationMs }, at) => {
	const broken = brokenWhy(result);
	return {
		repeat: at + 1,
		...(broken === undefined
			? { outcome: result.outcome }
			: { outcome: "broken", broken }),
		exit: result.exit,
		log: result.log,
		report: result.report,
		durationMs,
	};
};

/** `line` with the run's tag after its `prefix`. */
const retag = (line, prefix, tag) =>
	line.startsWith(prefix)
		? `${prefix}${tag}${line.slice(prefix.length)}`
		: `${tag}${line}`;

/** The runs (`n` asked for, the ones that ran) as one result: the last run's command,
    exit, log and report, the combined tests and outcome, every run's tagged lines. */
const combined = (runs, n, durationMs) => {
	const last = runs.at(-1).result;
	const repeats = runs.map(repeatOf);
	const tests = combinedTests(runs.map(({ result }) => result.tests));
	const tagged = (key, prefix) =>
		runs.flatMap(({ result }, at) =>
			result[key].map((line) => retag(line, prefix, tagOf(at + 1, n))),
		);
	const broken = repeats.find(({ outcome }) => outcome === "broken");
	const outcome = broken
		? {
				outcome: "broken",
				broken: `${tagOf(broken.repeat, n)}${broken.broken}`,
			}
		: {
				outcome: runsOutcome(
					repeats.map((r) => r.outcome),
					tests,
				),
			};
	return {
		runner: last.runner,
		exit: last.exit,
		log: last.log,
		report: last.report,
		tests,
		loadErrors: tagged("loadErrors", "load-error: "),
		diagnostics: tagged("diagnostics", "diagnostic: "),
		childRecordsIncomplete: runs.some(
			({ result }) => result.childRecordsIncomplete === true,
		),
		unchangedRed: [
			...new Set(runs.flatMap(({ result }) => result.unchangedRed ?? [])),
		],
		...outcome,
		repeats,
		durationMs,
	};
};

/** The result of `n` runs of `runOnce(tag)`: with n 1, its one run as it was before
    `--repeat`; else the runs combined, stopping after the first broken one. */
export const repeated = (n, runOnce) => {
	if (n === 1) return runOnce("");
	const started = performance.now();
	const runs = [];
	for (let i = 1; i <= n; i += 1) {
		const run = timedRun(runOnce, i, n);
		runs.push(run);
		if (brokenWhy(run.result) !== undefined) break;
	}
	return combined(runs, n, msSince(started));
};

/** What a slice with no test adds when `n` runs were asked for: nothing for one run,
    else no run and no time. */
export const noRuns = (n) => (n === 1 ? {} : { repeats: [], durationMs: 0 });

/** One `repeat <i>/<n>: <outcome>` line per run (none for one run). */
export const repeatLines = (result) =>
	(result.repeats ?? []).map(
		({ repeat, outcome, broken }) =>
			`${tagOf(repeat, result.call.repeat)}${outcome === "broken" ? `broken: ${broken}` : outcome}`,
	);
