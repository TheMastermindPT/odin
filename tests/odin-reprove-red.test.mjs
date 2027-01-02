// tests/odin-reprove-red.test.mjs — `odin reprove-red`, reprove-red.mjs as a judging
// command (contract 1). Every named test `failed` or `failed-import` in a red run is
// acceptable (exit 0); a named test in any other bucket, or a green or no-tests run, is
// changes-required (exit 1); an import red that left some named tests `unavailable` is
// uncertain (exit 0) with a ready-to-run call per unavailable test; a broken call or a
// broken run is verdict broken, data null, exit 2. The recorder stands in for pytest and
// vitest, so no runner needs to be installed.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import {
	formatReproveRed,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	HELPER,
	NODE,
	newRepo,
	put,
	TEST_TIMEOUT,
} from "./fixtures/reprove-red-harness.mjs";
import {
	JS_ID,
	JS_MISSING_IMPORT,
	jsBucket,
	jsImportsSliceModule,
	jsReportMissing,
	jsWhole,
	noTests,
	PW_X,
	PW_Y,
	PY_X,
	PY_Y,
	pwApart,
	pwCase,
	pyConftestRed,
	pyImportRed,
	pyInternalError,
	pySeveral,
	pyUncertain,
	pyUncertainSupport,
	stoppedReport,
	unknownOption,
	unknownRevision,
} from "./fixtures/reprove-red-scenarios.mjs";
import { validate } from "./helpers/json-schema.ts";
import { ODIN, runOdin } from "./helpers/odin.ts";

afterEach(cleanup);

/** `odin reprove-red ...args` in `repo`: exit code, envelope and its data. */
const odin = ({ repo, args }) => {
	const res = runOdin(["reprove-red", ...args], repo);
	const env = res.json();
	return { status: res.status, env, data: env.data };
};

let printedSchema;
/** The schema the command prints; it is the same for every run, so it is asked once. */
const schema = () => {
	printedSchema ??= runOdin(["reprove-red", "--schema"]).json();
	return printedSchema;
};

/** `odin reprove-red` on `scenario`, its envelope checked against the schema. */
const judged = (scenario) => {
	const run = odin(scenario);
	expect(validate(run.env, schema())).toEqual([]);
	return run;
};

/** A shell-like split of a call line, as Git Bash or any POSIX shell reads it: words
    split on spaces, a single-quoted part kept whole, a backslash escaping one character
    outside quotes (so `'\''` is a quote inside a quoted word). */
const shellWords = (line) =>
	[...line.matchAll(/(?:'[^']*'|\\.|[^\s'\\])+/g)].map(([word]) =>
		word.replace(/'([^']*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped),
	);

describe("odin reprove-red verdicts", () => {
	it(
		"every named test failed in a red run: acceptable, exit 0, buckets and reasons in data",
		() => {
			const s = jsBucket("failed");
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env).toMatchObject({ status: "ok", verdict: "acceptable" });
			expect(data).toMatchObject({
				outcome: "red",
				exit: 1,
				args: s.args,
				tests: [{ id: JS_ID, bucket: "failed", reason: "expected 5, got 0" }],
				rerun: [],
			});
		},
		TEST_TIMEOUT,
	);

	it.each([
		["an import red", pyImportRed],
		["a conftest import red", pyConftestRed],
	])(
		"%s with its named test failed-import: acceptable, exit 0",
		(_name, scenario) => {
			const { status, env, data } = judged(scenario());
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.outcome).toBe("red (import)");
			expect(data.tests.map((t) => [t.id, t.bucket])).toEqual([
				[PY_X, "failed-import"],
			]);
			expect(data.tests[0].reason).toMatch(/No module named 'tools'/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a whole red run (no named test) is acceptable",
		() => {
			const { status, env, data } = judged(jsWhole(1));
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data).toMatchObject({ outcome: "red", tests: [] });
		},
		TEST_TIMEOUT,
	);

	it.each(["passed", "skipped", "mixed", "not-found", "failed-to-load"])(
		"a named test %s in a red run: changes-required, exit 1",
		(bucket) => {
			const { status, env, data } = judged(jsBucket(bucket));
			expect(status).toBe(1);
			expect(env).toMatchObject({ status: "ok", verdict: "changes-required" });
			expect(data.tests).toEqual([
				expect.objectContaining({ id: JS_ID, bucket }),
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["a green run", () => jsWhole(0), "green"],
		["a green run naming a test", () => jsBucket("passed", 0), "green"],
		["a slice with no tests", noTests, "no-tests"],
	])(
		"%s: changes-required, exit 1",
		(_name, scenario, outcome) => {
			const { status, env, data } = judged(scenario());
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.outcome).toBe(outcome);
		},
		TEST_TIMEOUT,
	);

	// A JS/TS test that cannot load at the base only because it imports a module the
	// slice adds is the slice's expected red, read as `failed-import` the way the Python
	// rule reads one (W3a S1; this case pinned the earlier failed-to-load and was flipped).
	it(
		"a JS test failing to load on an import the slice adds is failed-import, red (import), acceptable",
		() => {
			const { status, env, data } = judged(jsImportsSliceModule());
			expect(status).toBe(0);
			expect(env).toMatchObject({ status: "ok", verdict: "acceptable" });
			expect(data.outcome).toBe("red (import)");
			expect(data.tests).toEqual([
				{
					id: JS_ID,
					bucket: "failed-import",
					reason: expect.stringMatching(JS_MISSING_IMPORT),
					green: "green",
					green_why: null,
				},
			]);
			expect(data.load_errors).toEqual([
				expect.stringMatching(/ \(the slice adds src\/sum\.mjs\)$/),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"an import red that left the named test unavailable: uncertain, exit 0, a ready call for it",
		() => {
			const s = pyUncertain();
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env).toMatchObject({ status: "ok", verdict: "uncertain" });
			expect(data.tests.map((t) => [t.id, t.bucket])).toEqual([
				[PY_Y, "unavailable"],
			]);
			expect(data.rerun).toHaveLength(1);
			const words = shellWords(data.rerun[0]);
			const tests = words.flatMap((w, i) =>
				words[i - 1] === "--test" ? [w] : [],
			);
			expect(tests).toEqual([PY_Y]);
			expect(words.slice(words.indexOf("--"))).toEqual(
				s.args.slice(s.args.indexOf("--")),
			);
			// The listed call runs as given.
			const again = odin({ repo: s.repo, args: words });
			expect(again.env.status).toBe("ok");
			expect(again.data.tests.map((t) => t.id)).toEqual([PY_Y]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red: a spec Playwright never reached runs on its own (odin#69)", () => {
	const FAILED = '<failure message="expected 1">trace</failure>';

	it(
		"the other file's test is judged in its own run: red, acceptable, nothing left to rerun",
		() => {
			const { status, env, data } = judged(pwApart(1, pwCase(FAILED)));
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.outcome).toBe("red (import)");
			expect(data.tests.map((t) => [t.id, t.bucket])).toEqual([
				[PW_X, "failed-import"],
				[PW_Y, "failed"],
			]);
			expect(data.rerun).toEqual([]);
			expect(data.follow_ups).toEqual([
				expect.objectContaining({ tests: [PW_Y], outcome: "red", exit: 1 }),
			]);
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(
					/the runner stopped before e2e\/y\.spec\.ts; re-proved it in its own run: red/,
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that passes in its own run is not red: changes-required",
		() => {
			const { status, env, data } = judged(pwApart(0, pwCase()));
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.tests.map((t) => t.bucket)).toEqual([
				"failed-import",
				"passed",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a follow-up run with no readable report is broken, never uncertain",
		() => {
			const { status, env } = judged(pwApart(1, undefined));
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(/e2e\/y\.spec\.ts.*report missing/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a broken run of the other file is broken, never red",
		() => {
			const report = stoppedReport({ message: "Error: no web server" });
			const { status, env } = judged(pwApart(1, report));
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toMatch(
				/e2e\/y\.spec\.ts.*playwright ran no test: Error: no web server/,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red --support in a ready call", () => {
	it(
		"the call for an unavailable test overlays the same support files",
		() => {
			const s = pyUncertainSupport();
			const { data } = judged(s);
			expect(data.support_overlaid).toEqual(["tests/helpers.py"]);
			expect(data.rerun).toHaveLength(1);
			const words = shellWords(data.rerun[0]);
			const at = words.indexOf("--support");
			expect(words[at + 1]).toBe("tests/helpers.py");
			const again = odin({ repo: s.repo, args: words });
			expect(again.data.support_overlaid).toEqual(["tests/helpers.py"]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red: a Python call proves one test", () => {
	/** The calls a refused call prints, each as its words after `odin reprove-red`. */
	const printed = ({ diagnostics }) =>
		diagnostics
			.filter((line) => line.startsWith("odin reprove-red "))
			.map((line) => shellWords(line).slice(2));
	/** `args` with the named tests `ids` only, after the other options. */
	const naming = (args, ids) => {
		const end = args.indexOf("--");
		const own = args
			.slice(0, end)
			.filter((_, i) => args[i - (i % 2)] !== "--test");
		return [...own, ...ids.flatMap((id) => ["--test", id]), ...args.slice(end)];
	};

	it.each([
		["two tests", [PY_X, PY_Y], []],
		["two cases of one test", [`${PY_X}[1]`, `${PY_X}[a b]`], []],
		["a pin's tests", [PY_X, PY_Y], ["--expect", "green", "--repeat", "2"]],
	])(
		"%s: broken, nothing run or recorded, and the call of each test is printed",
		(_name, ids, options) => {
			const s = pySeveral(ids);
			const args = [...options, ...s.args];
			const { status, env } = judged({ repo: s.repo, args });
			expect(status).toBe(2);
			expect(env).toMatchObject({ verdict: "broken", data: null });
			expect(env.summary).toMatch(/can pass only by what another left behind/);
			expect(printed(env)).toEqual(ids.map((id) => naming(args, [id])));
			expect(existsSync(join(s.repo, ".git", "odin"))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"the printed call runs as pasted",
		() => {
			const s = pySeveral();
			const [first] = printed(odin(s).env);
			const { env } = odin({ repo: s.repo, args: first });
			expect(env.data.tests.map((t) => t.id)).toEqual([PY_X]);
		},
		TEST_TIMEOUT,
	);

	it(
		"many tests: five calls, then how many more",
		() => {
			const ids = Array.from({ length: 8 }, (_, n) => `${PY_X}_${n}`);
			const { env } = judged(pySeveral(ids));
			expect(printed(env)).toHaveLength(5);
			expect(env.diagnostics.at(-1)).toBe(
				"and 3 more: the same call for each other test",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"one test named twice is one test",
		() => {
			const { env } = judged(pySeveral([PY_X, PY_X.replace("/", "\\")]));
			expect(env.status).toBe("ok");
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red broken", () => {
	it.each([
		["an unknown revision", unknownRevision, /unknown revision: no-such-rev/],
		["a broken run line", pyInternalError, /exit 3 \(pytest: internal error\)/],
		[
			"a red run whose promised report is missing",
			jsReportMissing,
			/report missing/,
		],
	])(
		"%s: verdict broken, data null, exit 2, the reason in diagnostics",
		(_name, scenario, why) => {
			const { status, env } = judged(scenario());
			expect(status).toBe(2);
			expect(env).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
			expect(env.diagnostics[0]).toMatch(why);
		},
		TEST_TIMEOUT,
	);

	it(
		"a call the parser rejects is broken with the usage",
		() => {
			const { status, env } = judged(unknownOption());
			expect(status).toBe(2);
			expect(env.summary).toBe("unknown option: --bogus");
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(
					/^usage: odin reprove-red \[--slice-file <path> \[--slice <id>\]\] \[--commit <rev>\] /,
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a broken run keeps the helper's lines in diagnostics",
		() => {
			const { env } = judged(pyInternalError());
			expect(env.diagnostics).toContainEqual(
				`test-result: unavailable ${PY_X}`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin reprove-red --schema", () => {
	it("is a draft 2020-12 schema that its own schema output and broken call satisfy", () => {
		const printed = schema();
		expect(printed.$schema).toBe(
			"https://json-schema.org/draft/2020-12/schema",
		);
		expect(printed.oneOf).toHaveLength(2);
		const broken = runOdin(["reprove-red"]).json();
		expect(broken.status).toBe("broken");
		expect(validate(broken, printed)).toEqual([]);
	});
});

// The stand-in for vitest at node_modules/vitest/vitest.mjs: writes a JUnit report to
// `--outputFile=` with the test `title` in each test file it is given, failing where the
// slice's `src/asks.mjs` is not there.
const fakeVitest = (
	title,
) => `import { existsSync, writeFileSync } from "node:fs";
const passes = existsSync("src/asks.mjs");
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
const files = args.filter((a) => a.endsWith(".test.mjs"));
const title = ${JSON.stringify(title)};
const cases = files.map((f) => '<testcase classname="' + f + '" name="' + title + '">' + (passes ? "" : '<failure message="red as expected"/>') + '</testcase>');
writeFileSync(out, "<testsuites><testsuite>" + cases.join("") + "</testsuite></testsuites>");
process.exit(passes ? 0 : 1);
`;

/** A repo whose one-commit slice adds the test `title` (red under the vitest stand-in),
    and `odin preflight`'s `data.reprove` lines for it: `{ repo, lines }`. */
const preflightLines = (title) => {
	const repo = newRepo();
	const git = (...args) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf-8" }).trim();
	put(repo, ".gitignore", "node_modules/\n");
	put(repo, "src/hook.mjs", "export const asks = () => false;\n");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	const base = git("rev-parse", "HEAD");
	put(repo, "src/asks.mjs", "export const asks = () => true;\n");
	put(repo, "tests/hook.test.mjs", `it(${JSON.stringify(title)}, () => {});\n`);
	git("add", "-A");
	git("commit", "-q", "-m", "candidate");
	const candidate = git("rev-parse", "HEAD");
	const vitest = join(repo, "node_modules/vitest/vitest.mjs");
	mkdirSync(dirname(vitest), { recursive: true });
	writeFileSync(vitest, fakeVitest(title));
	const slice = ".odin/artifacts/features/a/slices/01-s1.md";
	put(
		repo,
		slice,
		`### Test Contract: s1\n\n- **Behavior B1**: It asks.\n  - Test: \`${title}\` -> \`tests/hook.test.mjs\`\n`,
	);
	const preflight = runOdin(
		[
			"preflight",
			"--slice-file",
			slice,
			"--base",
			base,
			"--candidate",
			candidate,
		],
		repo,
	).json();
	return { repo, lines: preflight.data.reprove };
};

/** The one red test `title` in tests/hook.test.mjs, as `data.tests` lists it. */
const redTest = (title) => [
	{
		id: `tests/hook.test.mjs::${title}`,
		bucket: "failed",
		reason: "red as expected",
		green: "green",
		green_why: null,
	},
];

describe("odin reprove-red takes odin preflight's re-proof lines unchanged", () => {
	it(
		"each data.reprove line, split as a shell splits it, re-proves the slice red",
		() => {
			const { repo, lines } = preflightLines("b1_asks");
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatch(/ -- node node_modules\/vitest\/vitest\.mjs /);

			const { status, env, data } = odin({ repo, args: shellWords(lines[0]) });
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.tests).toEqual(redTest("b1_asks"));
		},
		TEST_TIMEOUT,
	);
});

// A test title with spaces and a `'`, the common shape (`B1: …`): only a title the shell
// kept whole matches the stand-in's report.
const SPACED_TITLE = "B1: it's asked before a push";

/** A single-quoted POSIX shell word for a path with no `'` (the node and bin paths). */
const quotedPath = (path) => `'${path}'`;

describe("odin preflight's re-proof line runs through a POSIX shell", () => {
	it(
		"a test title with spaces and a ' reaches odin reprove-red whole through sh -c",
		() => {
			const { repo, lines } = preflightLines(SPACED_TITLE);
			const [tail, ...rest] = lines;
			expect(rest).toEqual([]);

			const res = spawnSync(
				"sh",
				["-c", `${quotedPath(NODE)} ${quotedPath(ODIN)} reprove-red ${tail}`],
				{ cwd: repo, encoding: "utf-8" },
			);
			expect(res.stderr).toBe("");
			const env = JSON.parse(res.stdout);
			expect(env.verdict, res.stdout).toBe("acceptable");
			expect(res.status).toBe(0);
			expect(env.data.tests).toEqual(redTest(SPACED_TITLE));
		},
		TEST_TIMEOUT,
	);
});

// Parity: on the same call, the legacy CLI and `odin reprove-red` read one result.
// Intended differences, by design: the legacy CLI exits 0 for every run it reports
// (red, green, no-tests and a `result: broken:` run line alike) and 2 only for a broken
// call; odin judges that same result, so a green or no-tests run is exit 1, and a
// broken run line or a red run with an unreadable report is exit 2.
describe("odin reprove-red and the legacy CLI agree", () => {
	const CASES = [
		{
			name: "failed",
			scenario: () => jsBucket("failed"),
			legacyExit: 0,
			verdict: "acceptable",
			odinExit: 0,
		},
		{
			name: "import red",
			scenario: pyImportRed,
			legacyExit: 0,
			verdict: "acceptable",
			odinExit: 0,
		},
		{
			name: "passed",
			scenario: () => jsBucket("passed"),
			legacyExit: 0,
			verdict: "changes-required",
			odinExit: 1,
		},
		{
			name: "green",
			scenario: () => jsWhole(0),
			legacyExit: 0,
			verdict: "changes-required",
			odinExit: 1,
		},
		{
			name: "no-tests",
			scenario: noTests,
			legacyExit: 0,
			verdict: "changes-required",
			odinExit: 1,
		},
		{
			name: "unavailable",
			scenario: pyUncertain,
			legacyExit: 0,
			verdict: "uncertain",
			odinExit: 0,
		},
		{
			name: "broken run line",
			scenario: pyInternalError,
			legacyExit: 0,
			verdict: "broken",
			odinExit: 2,
		},
		{
			name: "report missing",
			scenario: jsReportMissing,
			legacyExit: 0,
			verdict: "broken",
			odinExit: 2,
		},
		{
			name: "unknown revision",
			scenario: unknownRevision,
			legacyExit: 2,
			verdict: "broken",
			odinExit: 2,
		},
		{
			name: "unknown option",
			scenario: unknownOption,
			legacyExit: 2,
			verdict: "broken",
			odinExit: 2,
		},
	];

	it.each(CASES)(
		"$name: the legacy exit and the odin verdict and exit come from one result",
		({ scenario, legacyExit, verdict, odinExit }) => {
			const s = scenario();
			const legacy = spawnSync(NODE, [HELPER, ...s.args], {
				cwd: s.repo,
				encoding: "utf-8",
			});
			const { status, env, data } = odin(s);
			expect(legacy.status).toBe(legacyExit);
			expect(status).toBe(odinExit);
			expect(env.verdict).toBe(verdict);
			if (legacyExit === 2) {
				expect(env.summary).toBe(
					legacy.stderr.trim().replace(/^reprove-red: broken: /, ""),
				);
				return;
			}
			const result = runReproveRed({ args: s.args, cwd: realPath(s.repo) });
			expect(formatReproveRed(result)).toBe(legacy.stdout);
			if (env.status === "ok") {
				expect(data.outcome).toBe(result.outcome);
				// The legacy CLI runs the base only: the green half is odin's own.
				expect(
					data.tests.map(({ id, bucket, reason }) => ({ id, bucket, reason })),
				).toEqual(
					result.tests.map(({ id, bucket, reason }) => ({
						id,
						bucket,
						reason: reason ?? null,
					})),
				);
			} else {
				expect(env.diagnostics).toEqual(
					expect.arrayContaining(legacy.stdout.trimEnd().split("\n")),
				);
			}
		},
		TEST_TIMEOUT,
	);
});

// issue #3: a Playwright spec in `web/`, next to vitest, re-proved end to end. The
// stand-in for Playwright at web/node_modules/@playwright/test/cli.js writes a JSON
// report (paths from its testDir, as Playwright writes them) to
// PLAYWRIGHT_JSON_OUTPUT_FILE, with every `test("…")` title of each spec it is given,
// failing where the slice's `src/login.ts` is not there.
const fakePlaywright = String.raw`const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const passes = existsSync("src/login.ts");
const ran = passes
	? { status: "expected", results: [{ status: "passed" }] }
	: { status: "unexpected", results: [{ status: "failed", error: { message: "Error: red as expected" } }] };
const rootDir = join(process.cwd(), "tests", "e2e");
const specs = process.argv.slice(2).filter((a) => a.endsWith(".spec.ts"));
const suites = specs.map((file) => {
	const titles = [...readFileSync(file, "utf-8").matchAll(/test\(("[^\n]*"), async/g)].map((m) => JSON.parse(m[1]));
	const rel = relative(rootDir, file).split(sep).join("/");
	return { title: rel, file: rel, suites: [], specs: titles.map((title) => ({ title, file: rel, tests: [
		{ projectName: "chromium", expectedStatus: "passed", ...ran },
	] })) };
});
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ config: { rootDir }, suites, errors: [] }));
process.exit(passes ? 0 : 1);
`;

// SPACED_TITLE's --test word as a POSIX shell word.
const QUOTED_SPEC = String.raw`'web/tests/e2e/login.spec.ts::B1: it'\''s asked before a push'`;

describe("odin preflight and odin reprove-red on a Playwright spec (issue #3)", () => {
	it(
		"a Playwright spec titled with spaces and a ' re-proves red through sh -c, run by Playwright",
		() => {
			const repo = newRepo();
			const git = (...args) =>
				execFileSync("git", args, { cwd: repo, encoding: "utf-8" }).trim();
			put(repo, ".gitignore", "node_modules/\n");
			put(repo, "web/package.json", "{}\n");
			put(
				repo,
				"web/playwright.config.ts",
				'export default defineConfig({ testDir: "./tests/e2e" });\n',
			);
			put(repo, "web/vitest.config.ts", "export default {};\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");
			const base = git("rev-parse", "HEAD");
			put(repo, "web/src/login.ts", "export const login = 1;\n");
			put(
				repo,
				"web/tests/e2e/login.spec.ts",
				`test(${JSON.stringify(SPACED_TITLE)}, async () => {});\n`,
			);
			git("add", "-A");
			git("commit", "-q", "-m", "candidate");
			const candidate = git("rev-parse", "HEAD");
			put(repo, "web/node_modules/vitest/vitest.mjs", "process.exit(9);\n");
			put(repo, "web/node_modules/@playwright/test/cli.js", fakePlaywright);
			const slice = ".odin/artifacts/features/a/slices/01-s1.md";
			put(
				repo,
				slice,
				`### Test Contract: s1\n\n- **Behavior B1**: It signs in.\n  - Test: \`${SPACED_TITLE}\` -> \`web/tests/e2e/login.spec.ts\`\n`,
			);
			const preflight = runOdin(
				[
					"preflight",
					"--slice-file",
					slice,
					"--base",
					base,
					"--candidate",
					candidate,
				],
				repo,
			).json();
			const [line, ...rest] = preflight.data.reprove;
			expect(rest).toEqual([]);
			expect(line).toBe(
				`--commit ${candidate} --base ${base} --test ${QUOTED_SPEC} --in web --link node_modules --env PLAYWRIGHT_JSON_OUTPUT_FILE={report} -- node node_modules/@playwright/test/cli.js test --reporter=json {tests}`,
			);

			const res = spawnSync(
				"sh",
				["-c", `${quotedPath(NODE)} ${quotedPath(ODIN)} reprove-red ${line}`],
				{ cwd: repo, encoding: "utf-8" },
			);
			expect(res.stderr).toBe("");
			const env = JSON.parse(res.stdout);
			expect(env.verdict, res.stdout).toBe("acceptable");
			expect(res.status).toBe(0);
			expect(env.data.tests).toEqual([
				{
					id: `web/tests/e2e/login.spec.ts::${SPACED_TITLE}`,
					bucket: "failed",
					reason: "Error: red as expected",
					green: "green",
					green_why: null,
				},
			]);
		},
		TEST_TIMEOUT,
	);
});
