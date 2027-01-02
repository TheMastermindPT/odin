// tests/reprove-red-repeat.test.mjs — `--repeat <n>`, the flaky-red check (W3a): the
// re-proof runs n times (1 to 5), each in a fresh scratch copy (and, in a Python run, a
// fresh import-guard folder) with its own log and report, and each named test's buckets
// across the runs combine into one: a test red in some runs only is `flaky`, which is
// never proven (changes-required). The first broken run stops the loop. Without
// `--repeat`, or with `--repeat 1`, both outputs are byte-identical to the ones before
// the flag existed (tests/fixtures/reprove-red-baseline.json, captured before it was
// built, plus the `data.support_overlaid: []` every envelope carries since odin#6, and
// pyUncertain's follow-up run and its diagnostic since odin#69, and the green half of the
// odin JSON since a red proof has both). A
// sequence runner stands in for the test runner: each run takes the next step
// of a plan kept outside the scratch copy, so no real runner is needed.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	ReproveUsageError,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	commitAll,
	NODE,
	newRepo,
	put,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import {
	collectionReport,
	FAILURE,
	JS_ID,
	JS_SLICE,
	JS_SYNTAX_LOAD,
	JS_TEST,
	jsBucket,
	jsCase,
	jsWhole,
	junit,
	MISSING_TOOLS,
	noTests,
	PY_SLICE,
	PY_X,
	PY_Y,
	pyUncertain,
} from "./fixtures/reprove-red-scenarios.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { normalizerFor } from "./helpers/reprove-normalize.mjs";

afterEach(cleanup);

// The sequence runner, committed as `seq.mjs` in each base. `--plan <file>` is a JSON
// list of steps `{ code, report?, leak?, sleep? }`; run i takes step i, writes its
// report (to `--junitxml=`), a `leak.txt` into its folder when `leak`, a clean import
// record when it runs under the guard, prints `run <i>` to its log, sleeps `sleep`
// seconds and exits `code`. Each run is recorded in `<plan>.runs`: its folder, its
// guard folder and whether it found `leak.txt` already there. A run on the slice's commit
// (its folder holds `slice-green.xml`) takes no step: that is its report, and it passes.
const SEQ = String.raw`import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
const args = process.argv.slice(2);
const plan = args[args.indexOf("--plan") + 1];
const steps = JSON.parse(readFileSync(plan, "utf-8"));
const seen = plan + ".runs";
const runs = existsSync(seen) ? JSON.parse(readFileSync(seen, "utf-8")) : [];
const isCommit = existsSync("slice-green.xml");
const step = isCommit
	? { code: 0, report: readFileSync("slice-green.xml", "utf-8") }
	: steps[runs.length];
const guard = (process.env.PYTHONPATH ?? "").split(delimiter)[0];
if (!isCommit) {
	runs.push({ cwd: process.cwd(), guard, leaked: existsSync("leak.txt") });
	writeFileSync(seen, JSON.stringify(runs));
}
const report = args.find((arg) => arg.startsWith("--junitxml="))?.slice(11);
if (step.report !== undefined) writeFileSync(report, step.report);
if (step.leak) writeFileSync("leak.txt", "written by run " + runs.length + "\n");
if (guard && existsSync(join(guard, "records"))) {
	const record = "start: 10\nrole: root\nppid: 1\npackage: " + guard + "\nmodule: " + process.cwd() + "/seq.mjs\nend: 10\n";
	writeFileSync(join(guard, "records", "clean"), record);
	writeFileSync(join(guard, "root"), "10");
}
process.stdout.write("run " + runs.length + "\n");
if (step.sleep) await new Promise((done) => setTimeout(done, step.sleep * 1000));
process.exit(step.code);
`;

/** A repository with the sequence runner at its base and a slice commit adding `slice`, on
    which every named test passes. */
const seqRepo = (slice) => {
	const repo = newRepo();
	put(repo, "seq.mjs", SEQ);
	put(repo, "README.md", "base\n");
	commitAll(repo, "base");
	for (const [path, text] of Object.entries(slice)) put(repo, path, text);
	const green = [PASSED, jsCase(B2), pyCase(PY_X, true), pyCase(PY_Y, true)];
	put(repo, "slice-green.xml", junit(green.join("")));
	return { repo, commit: commitAll(repo, "slice") };
};

/** A call re-proving `slice` with `--repeat <repeat>` (none when undefined), naming
    `names`, plus `options` before `--`, the runner taking `steps` in turn; `runs()`
    reads the runs it recorded and `reset()` starts the plan over. */
const seqCall = ({
	slice = JS_SLICE,
	names = [],
	steps,
	repeat,
	options = [],
}) => {
	const { repo, commit } = seqRepo(slice);
	const plan = join(tempDir(), "plan.json");
	writeFileSync(plan, JSON.stringify(steps));
	const args = [
		"--commit",
		commit,
		...(repeat === undefined ? [] : ["--repeat", String(repeat)]),
		...names.flatMap((id) => ["--test", id]),
		...options,
		"--",
		NODE,
		join(repo, "seq.mjs"),
		"--junitxml={report}",
		"{tests}",
		"--plan",
		plan,
	];
	const seen = `${plan}.runs`;
	return {
		repo,
		commit,
		args,
		runs: () =>
			existsSync(seen) ? JSON.parse(readFileSync(seen, "utf-8")) : [],
		reset: () => rmSync(seen, { force: true }),
	};
};

const resultOf = ({ repo, args }) => runReproveRed({ args, cwd: repo });

const schema = () => runOdin(["reprove-red", "--schema"]).json();

/** `odin reprove-red` on the call, its envelope checked against the schema. */
const judged = ({ repo, args }) => {
	const res = runOdin(["reprove-red", ...args], repo);
	const env = res.json();
	expect(validate(env, schema())).toEqual([]);
	return { status: res.status, env, data: env.data };
};

// ---- the runs' steps ----

const B2 = "b2 subs";
const JS_B2 = `${JS_TEST}::${B2}`;

/** A JS run whose report holds `cases`, exiting `code`. */
const jsRun = (cases, code = 1) => ({ code, report: junit(cases.join("")) });
const FAILED = jsCase("b1 adds", FAILURE);
const PASSED = jsCase("b1 adds");
const SKIPPED = jsCase("b1 adds", "<skipped/>");
const NOT_FOUND = jsCase("b9 other", FAILURE);

/** A pytest record of `id` (`tests/<module>.py::<function>`), failed unless `passed`. */
const pyCase = (id, passed = false) => {
	const [path, fn] = id.split("::");
	const classname = path.slice(0, -".py".length).replaceAll("/", ".");
	const body = passed ? "" : '<failure message="assert False">trace</failure>';
	return `<testcase classname="${classname}" name="${fn}">${body}</testcase>`;
};
/** pytest exiting 1 with every id failed. */
const pyRed = (...ids) => ({
	code: 1,
	report: junit(ids.map((id) => pyCase(id)).join("")),
});
/** pytest stopped while collecting test_x, an import of what the slice adds (exit 2). */
const PY_STOPPED = {
	code: 2,
	report: collectionReport(["tests.test_x"], MISSING_TOOLS),
};

const bucketsOf = (tests) => tests.map(({ id, bucket }) => [id, bucket]);

describe("--repeat: each named test's runs combine into one bucket", () => {
	it(
		"a test red in every run stays failed and acceptable, each run listed",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([FAILED]), jsRun([FAILED])],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("acceptable");
			expect(status).toBe(0);
			expect(data.outcome).toBe("red");
			expect(data.tests).toEqual([
				{
					id: JS_ID,
					bucket: "failed",
					reason: "expected 5, got 0",
					runs: ["failed", "failed"],
					green: "green",
					green_why: null,
				},
			]);
			expect(data.repeats.map((r) => [r.repeat, r.outcome, r.exit])).toEqual([
				[1, "red", 1],
				[2, "red", 1],
			]);
			const times = [
				data.duration_ms,
				...data.repeats.map((r) => r.duration_ms),
			];
			expect(times.every((ms) => Number.isInteger(ms) && ms >= 0)).toBe(true);
			expect(data.duration_ms).toBeGreaterThanOrEqual(
				data.repeats[1].duration_ms,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test red in one run of two is flaky, never proven: changes-required",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([FAILED]), jsRun([PASSED], 0)],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expect(env.summary).toBe(`flaky red: ${JS_ID} red in 1/2 runs`);
			expect(data.outcome).toBe("flaky");
			expect(data.tests).toEqual([
				{
					id: JS_ID,
					bucket: "flaky",
					reason: "red in 1/2 runs: failed, passed",
					runs: ["failed", "passed"],
					green: null,
					green_why: null,
				},
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"the text output names the combined bucket and adds one line per run",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([FAILED]), jsRun([PASSED], 0)],
				repeat: 2,
			});
			const lines = formatReproveRed(resultOf(s)).trimEnd().split("\n");
			expect(lines).toContain(`test-result: flaky ${JS_ID}`);
			expect(lines).toContain(
				`reason: ${JS_ID}: red in 1/2 runs: failed, passed`,
			);
			expect(lines.slice(-3)).toEqual([
				"repeat 1/2: red",
				"repeat 2/2: green",
				"result: flaky",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that passes in every run stays passed: changes-required",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([PASSED], 0), jsRun([PASSED], 0)],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expect(bucketsOf(data.tests)).toEqual([[JS_ID, "passed"]]);
			expect(data.outcome).toBe("green");
		},
		TEST_TIMEOUT,
	);

	it(
		"failed-import in one run and failed in the other is failed, both forms named: acceptable",
		() => {
			const s = seqCall({
				slice: PY_SLICE,
				names: [PY_X],
				steps: [PY_STOPPED, pyRed(PY_X)],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("acceptable");
			expect(status).toBe(0);
			expect(data.outcome).toBe("red");
			expect(data.tests).toEqual([
				{
					id: PY_X,
					bucket: "failed",
					// The forms, then the first run's own failure line, so the TDD audit
					// still shows the real failure text.
					reason: expect.stringMatching(
						/^red in 2\/2 runs \(failed-import, failed\): \S/,
					),
					runs: ["failed-import", "failed"],
					green: "green",
					green_why: null,
				},
			]);
			expect(data.load_errors).toEqual([
				"repeat 1/2: ModuleNotFoundError: No module named 'tools' (the slice adds tools/x.py)",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"failed in one run and not-found in the other is flaky",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([FAILED]), jsRun([NOT_FOUND])],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expect(data.tests[0]).toMatchObject({
				bucket: "flaky",
				reason: "red in 1/2 runs: failed, not-found",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"one test red in every run and another flaky: changes-required, the flaky one named",
		() => {
			const s = seqCall({
				names: [JS_ID, JS_B2],
				steps: [
					jsRun([FAILED, jsCase(B2, FAILURE)]),
					jsRun([FAILED, jsCase(B2)]),
				],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expect(bucketsOf(data.tests)).toEqual([
				[JS_ID, "failed"],
				[JS_B2, "flaky"],
			]);
			expect(env.summary).toBe(
				`flaky red: ${JS_B2} red in 1/2 runs; 1 of 2 tests not proven: ${JS_B2}`,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		{
			runs: "passed and skipped",
			slice: JS_SLICE,
			id: JS_ID,
			steps: [jsRun([PASSED], 0), jsRun([SKIPPED], 0)],
			reason: "inconsistent across 2 runs (0/2 red): passed, skipped",
		},
		{
			runs: "unavailable and passed",
			slice: PY_SLICE,
			id: PY_Y,
			steps: [PY_STOPPED, { code: 0, report: junit(pyCase(PY_Y, true)) }],
			reason: "inconsistent across 2 runs (0/2 red): unavailable, passed",
		},
	])(
		"$runs, never red, is flaky and never claims a red: changes-required",
		({ slice, id, steps, reason }) => {
			const { status, env, data } = judged(
				seqCall({ slice, names: [id], steps, repeat: 2 }),
			);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expect(data.tests[0]).toMatchObject({ id, bucket: "flaky", reason });
		},
		TEST_TIMEOUT,
	);
});

describe("--repeat: pytest stopping collection in one run only", () => {
	it(
		"keeps red (import), and the unavailable test's own follow-up run repeats too (odin#69)",
		() => {
			const s = seqCall({
				slice: PY_SLICE,
				names: [PY_X, PY_Y],
				steps: [PY_STOPPED, pyRed(PY_X, PY_Y), pyRed(PY_Y), pyRed(PY_Y)],
				repeat: 2,
			});
			const { status, env, data } = judged(s);
			expect(env.verdict, env.summary).toBe("acceptable");
			expect(status).toBe(0);
			expect(data.outcome).toBe("red (import)");
			expect(bucketsOf(data.tests)).toEqual([
				[PY_X, "failed"],
				[PY_Y, "failed"],
			]);
			expect(data.tests[1]).toMatchObject({ runs: ["failed", "failed"] });
			expect(data.rerun).toEqual([]);
			expect(data.follow_ups).toEqual([
				expect.objectContaining({ tests: [PY_Y], outcome: "red" }),
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("--repeat on a whole run (no named test)", () => {
	it.each([
		{
			runs: "red and red",
			slice: JS_SLICE,
			steps: [{ code: 1 }, { code: 1 }],
			outcome: "red",
			verdict: "acceptable",
		},
		{
			runs: "red (import) and red",
			slice: PY_SLICE,
			steps: [PY_STOPPED, pyRed(PY_X, PY_Y)],
			outcome: "red",
			verdict: "acceptable",
		},
		{
			runs: "red and green",
			slice: JS_SLICE,
			steps: [{ code: 1 }, { code: 0 }],
			outcome: "flaky",
			verdict: "changes-required",
		},
		{
			runs: "red and failed-to-load (odin#1)",
			slice: JS_SLICE,
			steps: [{ code: 1 }, jsRun([JS_SYNTAX_LOAD])],
			outcome: "failed-to-load",
			verdict: "changes-required",
		},
		{
			runs: "failed-to-load and green (odin#1)",
			slice: JS_SLICE,
			steps: [jsRun([JS_SYNTAX_LOAD]), { code: 0 }],
			outcome: "failed-to-load",
			verdict: "changes-required",
		},
	])(
		"$runs: $outcome, $verdict",
		({ slice, steps, outcome, verdict }) => {
			const { env, data } = judged(seqCall({ slice, steps, repeat: 2 }));
			expect(data.outcome).toBe(outcome);
			expect(env.verdict).toBe(verdict);
			if (outcome === "flaky")
				expect(env.summary).toBe("flaky red: the whole run red in 1/2 runs");
		},
		TEST_TIMEOUT,
	);
});

describe("--repeat: a broken run stops the loop", () => {
	it(
		"a run that times out is broken, named by its repeat, and no later run starts",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [
					jsRun([FAILED]),
					{ ...jsRun([FAILED]), sleep: 20 },
					jsRun([FAILED]),
				],
				repeat: 3,
				options: ["--timeout", "2"],
			});
			const { status, env } = judged(s);
			expect(status).toBe(2);
			expect(env).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
			expect(env.summary).toBe(
				"repeat 2/3: timed out after 2s (the machine may be busy: re-run, or raise --timeout)",
			);
			expect(s.runs()).toHaveLength(2);
			s.reset();
			const cli = runHelper(s.args, s.repo);
			expect(s.runs()).toHaveLength(2);
			expect(cli.status).toBe(2);
			expect(cli.stderr).toBe(
				"reprove-red: broken: repeat 2/3: timed out after 2s (the machine may be busy: re-run, or raise --timeout)\n",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a broken run line in the first run stops there, named by its repeat",
		() => {
			const s = seqCall({
				slice: PY_SLICE,
				names: [PY_X],
				steps: [{ code: 3, report: junit("") }, pyRed(PY_X), pyRed(PY_X)],
				repeat: 3,
			});
			const stop =
				"exit 3 (pytest: internal error): what pytest said is not kept here: read the log that odin reprove-red names in its output";
			const result = resultOf(s);
			expect(result).toMatchObject({
				outcome: "broken",
				broken: `repeat 1/3: ${stop}`,
			});
			expect(s.runs()).toHaveLength(1);
			const lines = formatReproveRed(result).trimEnd().split("\n");
			expect(lines.slice(-2)).toEqual([
				`repeat 1/3: broken: ${stop}`,
				`result: broken: repeat 1/3: ${stop}`,
			]);
			s.reset();
			const { status, env } = judged(s);
			expect(status).toBe(2);
			expect(env.summary).toBe(`run broken: repeat 1/3: ${stop}`);
		},
		TEST_TIMEOUT,
	);

	it(
		"a red run whose promised report is missing is broken and stops the loop",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [{ code: 1 }, jsRun([FAILED])],
				repeat: 2,
			});
			expect(resultOf(s)).toMatchObject({
				outcome: "broken",
				broken:
					"repeat 1/2: report missing: named tests unavailable in a red run",
			});
			expect(s.runs()).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);
});

describe("--repeat: what each run starts from and leaves", () => {
	it(
		"a slice with no test runs nothing: no-tests at once, no run listed",
		() => {
			const s = seqCall({
				slice: { "src/sum.mjs": "export const x = 1;\n" },
				steps: [{ code: 1 }],
				repeat: 3,
			});
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data).toMatchObject({ outcome: "no-tests", repeats: [] });
			expect(s.runs()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"each run has its own log and report, run 1's kept after run 2, and a stale one is never read",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([FAILED]), jsRun([FAILED]), jsRun([FAILED]), { code: 1 }],
				repeat: 2,
			});
			const first = resultOf(s);
			const [one, two] = first.repeats;
			expect(one.log).toMatch(/\.r1\.log$/);
			expect(two.log).toMatch(/\.r2\.log$/);
			expect(one.report).toMatch(/\.r1\.report$/);
			expect(two.report).toMatch(/\.r2\.report$/);
			expect(readFileSync(one.log, "utf-8")).toBe("run 1\n");
			expect(readFileSync(two.log, "utf-8")).toBe("run 2\n");
			expect(existsSync(one.report) && existsSync(two.report)).toBe(true);
			expect([first.exit, first.log, first.report]).toEqual([
				1,
				two.log,
				two.report,
			]);
			// The second call's run 2 writes no report: run 2's report of the first call
			// is removed before it runs, so the report reads missing.
			expect(resultOf(s)).toMatchObject({
				outcome: "broken",
				broken:
					"repeat 2/2: report missing: named tests unavailable in a red run",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a file a test writes in run 1 is not there in run 2: every run gets a fresh scratch copy",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [{ ...jsRun([FAILED]), leak: true }, jsRun([FAILED])],
				repeat: 2,
			});
			expect(resultOf(s).outcome).toBe("red");
			const runs = s.runs();
			expect(runs.map((r) => r.leaked)).toEqual([false, false]);
			expect(runs.some((r) => existsSync(r.cwd))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Python run gets a fresh import-guard folder each time, each removed after",
		() => {
			const s = seqCall({
				slice: PY_SLICE,
				names: [PY_X],
				steps: [pyRed(PY_X), pyRed(PY_X)],
				repeat: 2,
			});
			expect(resultOf(s).outcome).toBe("red");
			const [one, two] = s.runs().map((r) => r.guard);
			expect(one).toBeTruthy();
			expect(one).not.toBe(two);
			expect(existsSync(one) || existsSync(two)).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

describe("--repeat <n> is a whole number from 1 to 5, given once", () => {
	const BAD = (value) =>
		`--repeat needs a whole number from 1 to 5, got: ${value}`;
	it.each([
		["0", ["--repeat", "0"], BAD("0")],
		["6", ["--repeat", "6"], BAD("6")],
		["-1", ["--repeat", "-1"], BAD("-1")],
		["1.5", ["--repeat", "1.5"], BAD("1.5")],
		["abc", ["--repeat", "abc"], BAD("abc")],
		[
			"a second --repeat",
			["--repeat", "2", "--repeat", "2"],
			"--repeat given more than once",
		],
	])(
		"%s is a usage error, exit 2",
		(_name, options, why) => {
			const s = seqCall({ names: [JS_ID], steps: [jsRun([FAILED])], options });
			expect(() => resultOf(s)).toThrow(ReproveUsageError);
			const cli = runHelper(s.args, s.repo);
			expect(cli.status).toBe(2);
			expect(cli.stderr).toBe(`reprove-red: broken: ${why}
`);
			const { status, env } = judged(s);
			expect(status).toBe(2);
			expect(env.summary).toBe(why);
			expect(s.runs()).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a --repeat after -- is the runner's argument",
		() => {
			const s = seqCall({ names: [JS_ID], steps: [jsRun([FAILED])] });
			s.args.push("--repeat", "9");
			const result = resultOf(s);
			expect(result.runner.slice(-2)).toEqual(["--repeat", "9"]);
			expect(result.repeats).toBeUndefined();
			expect(s.runs()).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);
});

/** The call `s` with its plan started over, so it runs its steps again. */
const seqReset = (s) => {
	s.reset();
	return s;
};

describe("A2: --expect green with --repeat, a refactor pin held in every run or not at all", () => {
	it(
		"a pin passing in every run is acceptable, exit 0, outcome green",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([PASSED], 0), jsRun([PASSED], 0)],
				repeat: 2,
				options: ["--expect", "green"],
			});
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.outcome).toBe("green");
			expect(data.tests[0].runs).toEqual(["passed", "passed"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a pin failing in one run of two is flaky, changes-required, never a failing pin",
		() => {
			const s = seqCall({
				names: [JS_ID],
				steps: [jsRun([PASSED], 0), jsRun([FAILED])],
				repeat: 2,
				options: ["--expect", "green"],
			});
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.outcome).toBe("flaky");
			expect(env.summary).toContain(
				`${JS_ID}: pin flaky at base (red in 1/2 runs: passed, failed)`,
			);
			expect(env.summary).not.toContain("does not describe current behaviour");
			const lines = formatReproveRed(resultOf(seqReset(s)))
				.trimEnd()
				.split("\n");
			expect(lines.at(-2)).toBe(
				`pin: changes-required: ${JS_ID}: pin flaky at base (red in 1/2 runs: passed, failed)`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a whole run green once and red once is flaky: changes-required",
		() => {
			const s = seqCall({
				steps: [jsRun([PASSED], 0), jsRun([FAILED], 1)],
				repeat: 2,
				options: ["--expect", "green"],
			});
			const { status, env } = judged(s);
			expect(status).toBe(1);
			expect(env.summary).toContain(
				"pin flaky at base: the whole run red in 1/2 runs",
			);
		},
		TEST_TIMEOUT,
	);
});

const BASELINE = JSON.parse(
	readFileSync(
		new URL("./fixtures/reprove-red-baseline.json", import.meta.url),
		"utf-8",
	),
);

/** `args` with `--repeat 1` after the commit. */
const withRepeatOne = (args) => [
	...args.slice(0, 2),
	"--repeat",
	"1",
	...args.slice(2),
];

describe("without --repeat, or with --repeat 1, the output is what it was before the flag", () => {
	it.each([
		["jsFailed", () => jsBucket("failed")],
		["jsWholeRed", () => jsWhole(1)],
		["noTests", noTests],
		["pyUncertain", pyUncertain],
	])(
		"%s: the legacy text and the odin JSON match the baseline byte for byte",
		(name, scenario) => {
			const s = scenario();
			const commit = s.args[s.args.indexOf("--commit") + 1];
			const norm = normalizerFor(s.repo, commit);
			const odinJson = (args) =>
				norm(JSON.parse(runOdin(["reprove-red", ...args], s.repo).stdout));
			// Compared as text, so the keys' order counts too.
			const expected = JSON.stringify(BASELINE[name].odin);
			expect(norm(runHelper(s.args, s.repo).stdout)).toBe(BASELINE[name].text);
			expect(JSON.stringify(odinJson(s.args))).toBe(expected);

			// `data.args` echoes the call, so it alone names the `--repeat 1` given.
			const once = withRepeatOne(s.args);
			expect(norm(runHelper(once, s.repo).stdout)).toBe(BASELINE[name].text);
			const odin = odinJson(once);
			expect(odin.data.args).toEqual(norm(once));
			odin.data.args = BASELINE[name].odin.data.args;
			expect(JSON.stringify(odin)).toBe(expected);
		},
		TEST_TIMEOUT,
	);
});
