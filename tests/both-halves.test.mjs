// tests/both-halves.test.mjs: a red proof has two halves (src/green-half.ts): the test
// fails on the base, and it passes on the slice's commit. `odin reprove-red` judges both
// for each test, says why whenever it cannot tell, and records both; a record from before
// this rule keeps its meaning. A stand-in runner (proof-fixtures.mjs SIDE) reads
// `side.json` from the copy it runs in, so the base and the commit each give their own
// report; `counter` counts the runs.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { envelopeSchema } from "../src/contract.ts";
import { reproveRedCommand } from "../src/reprove-red.ts";
import { cleanup, TEST_TIMEOUT } from "./fixtures/reprove-red-harness.mjs";
import {
	PW_X,
	PW_Y,
	PY_X,
	PY_Y,
	pwApart,
	pwCase,
	pyWhole,
} from "./fixtures/reprove-red-scenarios.mjs";
import { accept, aTest, on, owedOf } from "./helpers/accept-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import {
	next,
	preflightAt,
	proofLine,
	redAt,
	S1,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	idOf,
	odin,
	records,
	redRuns,
	report,
	reprove,
	sliceRepo,
	TEST_FILE,
} from "./helpers/proof-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";

const { temp, clean } = temps("odin-both-halves-");
afterEach(() => {
	clean();
	cleanup();
});

const ADDS = "B1: adds";
const SUBTRACTS = "B2: subtracts";
const FAILS = report({ [ADDS]: false });
const SKIPPED = `<testcase classname="${TEST_FILE}" name="${ADDS}"><skipped/></testcase>`;
const suite = (cases) =>
	`<?xml version="1.0"?><testsuites><testsuite name="t">${cases}</testsuite></testsuites>`;
const caseOf = (name, body = "") =>
	`<testcase classname="${TEST_FILE}" name="${name}">${body}</testcase>`;

/** A slice whose base fails `ADDS` and whose commit runs as `commitRun`; `runs()` says how
    many times the runner started. */
const slice = (commitRun, baseRun = { code: 1, report: FAILS }) => {
	const counter = join(temp(), "count.txt");
	const counted = { counter, breakOn: [] };
	const r = sliceRepo(temp(), {
		baseRun: { ...counted, ...baseRun },
		commitRun: { ...counted, ...commitRun },
	});
	return { ...r, runs: () => Number(readFileSync(counter, "utf-8")) };
};

/** `odin reprove-red` naming `titles`, its envelope checked against the schema. */
const prove = (r, titles = [ADDS], extra = []) => {
	const out = reprove(r.dir, r, titles, extra);
	expect(validate(out.envelope, envelopeSchema(reproveRedCommand))).toEqual([]);
	return out;
};

const halves = ({ envelope }) =>
	envelope.data.tests.map((t) => [t.id, t.bucket, t.green]);

const shown = (r) =>
	odin(r.dir, ["proof", "show"]).envelope.data.rows.map((row) => row.state);

describe("both halves of a red proof", () => {
	it(
		"a test that fails on the base and passes on the commit is proven by two runs",
		() => {
			const r = slice(redRuns([ADDS]).commitRun);
			const out = prove(r);
			expect(out.exitCode).toBe(0);
			expect(out.envelope.verdict).toBe("acceptable");
			expect(halves(out)).toEqual([[idOf(ADDS), "failed", "green"]]);
			expect(out.envelope.data.green).toMatchObject({
				state: "green",
				outcome: "green",
				exit: 0,
				log: expect.stringMatching(/\.commit\.log$/),
			});
			expect(r.runs()).toBe(2);
			const [line] = records(r.dir);
			expect(line.green_half).toBe("green");
			expect(line.tests[0]).toMatchObject({
				two_sided: "red",
				two_sided_why: null,
			});
			expect(odin(r.dir, ["proof", "show"]).envelope.data.lines).toEqual([
				`alpha s1 B1: red proven at ${r.Y.slice(0, 12)}; green green`,
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that fails on the commit too is changes-required, named, and only that one",
		() => {
			const r = slice(
				{ code: 1, report: report({ [ADDS]: true, [SUBTRACTS]: false }) },
				{ code: 1, report: report({ [ADDS]: false, [SUBTRACTS]: false }) },
			);
			const out = prove(r, [ADDS, SUBTRACTS]);
			expect(out.exitCode).toBe(1);
			expect(out.envelope.verdict).toBe("changes-required");
			expect(halves(out)).toEqual([
				[idOf(ADDS), "failed", "green"],
				[idOf(SUBTRACTS), "failed", "fails"],
			]);
			expect(out.envelope.summary).toContain(
				`not green on the commit: ${idOf(SUBTRACTS)}: it fails on the commit too (expected 2, got 0)`,
			);
			expect(shown(r)).toEqual([
				"proven",
				expect.stringMatching(
					/^not-green \(it fails on the commit too \(expected 2, got 0\)\. To go on: .*--unproven\)$/,
				),
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		{
			name: "skipped",
			run: { code: 0, report: suite(SKIPPED) },
			state: "untold",
			why: /^it is skipped on the commit\. To go on: .*--unproven$/,
		},
		{
			name: "some cases skipped",
			run: { code: 0, report: suite(SKIPPED + caseOf(ADDS)) },
			state: "untold",
			why: /^some of its cases are skipped on the commit\. To go on: .*--unproven$/,
		},
		{
			name: "some cases failing",
			run: {
				code: 1,
				report: suite(caseOf(ADDS) + caseOf(ADDS, "<failure message='x'/>")),
			},
			state: "fails",
			why: /^some of its cases fail on the commit \(x\)\. To go on: .*--unproven$/,
		},
		{
			name: "missing from the report",
			run: { code: 0, report: suite(caseOf("B9: other")) },
			state: "fails",
			why: /^the run on the commit holds no such test\. To go on: check its title/,
		},
		{
			name: "in a file that does not load",
			run: {
				code: 1,
				report: suite(caseOf(TEST_FILE, "<failure message='bad syntax'/>")),
			},
			state: "fails",
			why: /^its file does not load on the commit \(bad syntax\)\. To go on: /,
		},
		{
			name: "in a run with no report",
			run: { code: 0, report: null },
			state: "untold",
			why: /^the run on the commit left no report \(missing\)\. To go on: .*--unproven$/,
		},
		{
			name: "in a run its report calls broken",
			run: { code: 1, report: JSON.stringify({ testResults: [] }) },
			state: "untold",
			why: /^the run on the commit is broken \(jest ran no test file\)\. To go on: .*--unproven$/,
		},
	])(
		"a test $name on the commit is $state, and says why",
		({ run, state, why }) => {
			const r = slice(run);
			const out = prove(r);
			const [test] = out.envelope.data.tests;
			expect(test.green).toBe(state);
			expect(test.green_why).toMatch(why);
			const verdict = state === "fails" ? "changes-required" : "uncertain";
			expect(out.envelope.verdict).toBe(verdict);
			const [line] = records(r.dir);
			expect(line.tests[0].two_sided_why).toBe(test.green_why);
			const kind = state === "fails" ? "not-green" : "unsure";
			expect(shown(r)).toEqual([`${kind} (${test.green_why})`]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a commit side that does not finish is uncertain, with the reason and the way on",
		() => {
			const r = slice({ code: 0, sleep: 30, report: null });
			const out = prove(r, [ADDS], ["--timeout", "4"]);
			expect(out.exitCode).toBe(0);
			expect(out.envelope.verdict).toBe("uncertain");
			expect(out.envelope.data.green).toMatchObject({
				state: "untold",
				outcome: null,
				log: null,
			});
			expect(out.envelope.data.tests[0].green_why).toMatch(
				/^the commit side did not run \(timed out after 4s .*\)\. To go on: .*odin accept --unproven$/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a link that is unsafe at the commit says to drop it and install in the command, not to run again",
		() => {
			const r = slice(redRuns([ADDS]).commitRun);
			// The commit needs other dependencies than the working tree has installed.
			put(r.dir, "package.json", '{"name":"t"}\n');
			git(r.dir, "add", "package.json");
			git(r.dir, "commit", "-q", "--amend", "--no-edit");
			const Y = git(r.dir, "rev-parse", "HEAD");
			git(r.dir, "switch", "-q", "main");
			put(r.dir, "node_modules/x/index.js", "");
			const out = prove({ ...r, Y }, [ADDS], ["--link", "node_modules"]);
			expect(out.envelope.verdict).toBe("uncertain");
			const { green_why: why } = out.envelope.data.tests[0];
			expect(why).toMatch(/--link node_modules is unsafe at the commit/);
			expect(why).toMatch(/To go on: drop that --link and install in the/);
			expect(why).not.toContain("run it again");
		},
		TEST_TIMEOUT,
	);

	it(
		"a named test that passed while the runner ended non-zero is green, with one diagnostic",
		() => {
			const r = slice({ code: 7, report: report({ [ADDS]: true }) });
			const { envelope } = prove(r);
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.diagnostics.filter((d) => d.includes("exit 7"))).toEqual([
				expect.stringMatching(
					/^the named tests passed on the commit, but the runner ended with exit 7 there: see .*\.commit\.log$/,
				),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that passed on the base has no second half, and costs no second run",
		() => {
			const passes = { code: 0, report: report({ [ADDS]: true }) };
			const r = slice(passes, passes);
			const out = prove(r);
			expect(out.envelope.verdict).toBe("changes-required");
			expect(halves(out)).toEqual([[idOf(ADDS), "passed", null]]);
			expect(out.envelope.data.green).toBeNull();
			expect(r.runs()).toBe(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"a refactor pin has no second half",
		() => {
			const passes = { code: 0, report: report({ [ADDS]: true }) };
			const r = slice(passes, passes);
			const out = prove(r, [ADDS], ["--expect", "green"]);
			expect(out.envelope.verdict).toBe("acceptable");
			expect(out.envelope.data).not.toHaveProperty("green");
			expect(out.envelope.data.tests[0]).not.toHaveProperty("green");
			expect(records(r.dir)[0]).not.toHaveProperty("green_half");
			expect(r.runs()).toBe(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"--repeat runs both halves each time: green in some runs only is not green",
		() => {
			const passes = report({ [ADDS]: true });
			const r = slice({ code: 0, report: passes });
			expect(
				prove(r, [ADDS], ["--repeat", "2"]).envelope.data.tests[0].green,
			).toBe("green");
			expect(r.runs()).toBe(4);
			// Runs 1 and 2 are the base's, 3 and 4 the commit's: the last leaves no report.
			const counter = join(temp(), "count.txt");
			const flaky = sliceRepo(temp(), {
				baseRun: { code: 1, report: FAILS, counter, breakOn: [] },
				commitRun: { code: 0, report: passes, counter, breakOn: [4] },
			});
			const out = prove(flaky, [ADDS], ["--repeat", "2"]);
			expect(out.envelope.verdict).toBe("uncertain");
			expect(out.envelope.data.tests[0].green_why).toMatch(/repeat 2\/2/);
		},
		TEST_TIMEOUT,
	);
});

describe("both halves of a run that names no test", () => {
	const OTHER_FILE = '<testcase classname="tests/old.test.mjs" name="helper"/>';
	/** The why of a changed test file nothing shows to pass. */
	const untoldFile = (what) =>
		expect.stringMatching(
			new RegExp(
				`^${RegExp.escape(`nothing shows that every changed test passes on the commit: ${what}. To go on: `)}.*--test.*--unproven$`,
			),
		);

	it.each([
		{
			name: "passing",
			run: { code: 0, report: report({ [ADDS]: true }) },
			verdict: "acceptable",
			state: "green",
			why: null,
		},
		{
			name: "failing",
			run: { code: 1, report: report({ [ADDS]: true, [SUBTRACTS]: false }) },
			verdict: "changes-required",
			state: "fails",
			why: expect.stringMatching(
				/^it fails on the commit too \(tests\/a\.test\.mjs::B2: subtracts: expected 2, got 0\)\. To go on: .*--unproven$/,
			),
		},
		{
			name: "all skipped",
			run: { code: 0, report: suite(SKIPPED) },
			verdict: "uncertain",
			state: "untold",
			why: untoldFile(`${TEST_FILE} (skipped: ${ADDS})`),
		},
		{
			name: "one skipped beside one that passes",
			run: { code: 0, report: suite(SKIPPED + caseOf(SUBTRACTS)) },
			verdict: "uncertain",
			state: "untold",
			why: untoldFile(`${TEST_FILE} (skipped: ${ADDS})`),
		},
		{
			name: "only a test of a file the slice did not change passing",
			run: { code: 0, report: suite(OTHER_FILE) },
			verdict: "uncertain",
			state: "untold",
			why: untoldFile(`${TEST_FILE} (no result)`),
		},
		{
			name: "passing, a file the slice did not change holding a skip",
			run: {
				code: 0,
				report: suite(
					caseOf(ADDS) + OTHER_FILE.replace("/>", "><skipped/></testcase>"),
				),
			},
			verdict: "acceptable",
			state: "green",
			why: null,
		},
		{
			name: "passing, its file told by the `file` attribute alone",
			run: {
				code: 0,
				report: suite(
					`<testcase classname="test" name="${ADDS}" file="${TEST_FILE.replace("/", "\\")}"/>`,
				),
			},
			verdict: "acceptable",
			state: "green",
			why: null,
		},
		{
			name: "leaving no report with exit 0",
			run: { code: 0, report: null },
			verdict: "uncertain",
			state: "untold",
			why: expect.stringMatching(
				/^the run on the commit left no report \(missing\)\. To go on: .*--unproven$/,
			),
		},
		{
			name: "leaving a report nobody can read with exit 0",
			run: { code: 0, report: "not a report" },
			verdict: "uncertain",
			state: "untold",
			why: expect.stringMatching(
				/^the run on the commit left no report \(broken: .*\)\. To go on: /,
			),
		},
	])(
		"$name on the commit: $verdict",
		({ run, verdict, state, why }) => {
			const r = slice(run);
			const out = prove(r, []);
			expect(out.envelope.verdict).toBe(verdict);
			expect(out.envelope.data.green).toMatchObject({ state, why });
			expect(records(r.dir)[0].green_half).toBe(state);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["every changed file passing", [PY_X, PY_Y], "green", /^$/],
		["one of two changed files not run", [PY_X], "untold", /test_y\.py/],
		["no readable report", null, "untold", /no readable report/],
	])(
		"a Python run, %s: %s",
		(_, passed, state, why) => {
			const { repo, args } = pyWhole(passed);
			const { envelope } = odin(repo, ["reprove-red", ...args]);
			expect(envelope.data.green.state).toBe(state);
			expect(envelope.data.green.why ?? "").toMatch(why);
		},
		TEST_TIMEOUT,
	);
});

describe("a mixed run: an import failure beside tests the runner never reached", () => {
	const FAILED = '<failure message="assert False">trace</failure>';

	it.each([
		{ code: 1, body: FAILED, bucket: "failed", green: "green", why: null },
		{ code: 0, body: "", bucket: "passed", green: null, why: null },
	])(
		"the test of the other file is judged by its own runs: $bucket",
		({ code, body, bucket, green, why }) => {
			const { repo, args } = pwApart(code, pwCase(body));
			const { envelope } = odin(repo, ["reprove-red", ...args]);
			expect(envelope.data.tests).toEqual([
				expect.objectContaining({
					id: PW_X,
					bucket: "failed-import",
					green: "green",
				}),
				expect.objectContaining({ id: PW_Y, bucket, green, green_why: why }),
			]);
			const [line] = records(repo);
			expect(line.tests.map((t) => t.two_sided)).toEqual([
				"red",
				green === null ? null : "red",
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("the gate asks for the green half as for the red one", () => {
	const HALF = (two_sided, two_sided_why = null) => ({
		...aTest("tests/a.test.mjs::B2: subtracts", "B2", "failed"),
		two_sided,
		two_sided_why,
	});
	/** Slice s1 with its preflight and B1 proven, and B2's line as `fields` has it. */
	const built = (fields) => {
		const w = world(temp());
		preflightAt(w.dir, w.Y, "acceptable", on(w));
		redAt(w.dir, w.Y, "B1", on(w));
		proofLine(w.dir, { commit: w.Y, ...on(w), ...fields });
		return w;
	};
	const accepted = (w, ...more) =>
		accept(w.dir, S1, "--commit", w.Y, "--check", ...more);
	/** The question that lets the developer accept `w` without the proof. */
	const askedOf = (w) =>
		accept(w.dir, S1, "--commit", w.Y, "--unproven", "no database here")
			.envelope.data.question.question;

	it.each([
		["no green half", HALF(null)],
		["a shadow that said broken", HALF("broken", "commit side: skipped")],
		["a bare unknown", HALF("unknown")],
	])(
		"a red from an older odin, with %s, stays proven",
		(_, test) => {
			const w = built({ tests: [test] });
			expect(accepted(w).envelope.data.decision).toBe("ready");
			expect(next(w.dir).envelope.data.state).not.toMatch(/proof|red|gate/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that fails on the commit is a failed proof; a person may still accept, told so",
		() => {
			const w = built({
				verdict: "changes-required",
				green_half: "fails",
				tests: [
					HALF(
						"broken",
						"it fails on the commit too (connect ECONNREFUSED). To go on: fix it",
					),
				],
			});
			const step = next(w.dir).envelope;
			expect(step.data.state).toBe("proof-failed");
			expect(step.next).toContain(
				"B2: not-green (it fails on the commit too (connect ECONNREFUSED). To go on: fix it)",
			);
			const refused = accepted(w);
			expect(refused.exitCode).toBe(1);
			expect(owedOf(refused)).toHaveLength(1);
			expect(refused.envelope.summary).toMatch(
				/whose test cannot pass on this computer.*--unproven/,
			);
			expect(owedOf(refused)[0].run).toMatch(
				/needs an ignored file, a build or a service, make it in the command/,
			);
			expect(askedOf(w)).toContain(
				"the test of parse-v1 B2 (red) does not pass on this slice's own commit, in a clean copy of it: it fails on the commit too (connect ECONNREFUSED). The reason given: no database here.",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a green half nobody could tell is no pass, and its reason reaches the developer",
		() => {
			const w = built({
				verdict: "uncertain",
				green_half: "untold",
				tests: [
					{ ...HALF("red"), id: "tests/a.test.mjs::B1: adds", behaviour: "B1" },
					HALF("unknown", "it is skipped on the commit"),
				],
			});
			const step = next(w.dir).envelope;
			expect(step.data.state).toBe("gate-broken");
			expect(step.next).toContain("unsure (it is skipped on the commit)");
			const owed = owedOf(accepted(w));
			expect(owed).toHaveLength(1);
			expect(owed[0].what).toContain("unsure (it is skipped on the commit)");
			expect(askedOf(w)).toContain(
				"the proof of parse-v1 B2 (red) ran and does not tell: it is skipped on the commit. The reason given: no database here.",
			);
		},
		TEST_TIMEOUT,
	);
});
