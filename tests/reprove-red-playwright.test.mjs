// tests/reprove-red-playwright.test.mjs — reprove-red on a Playwright run (issue #3).
// Playwright writes its JSON report to the file PLAYWRIGHT_JSON_OUTPUT_FILE names, so the
// call passes `--env PLAYWRIGHT_JSON_OUTPUT_FILE={report}`; its JUnit report is not used,
// since it leaves out a spec that failed to load. The report's paths are from the
// config's testDir (its `config.rootDir`), so each is read from the run folder before a
// named test is matched; a nested title is `describe › title`, one record per project.
// A stand-in copies a prepared report, so no Playwright needs to be installed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	lastLine,
	NODE,
	newRepo,
	put,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";

afterEach(cleanup);

// The Playwright stand-in, committed as `web/pw.mjs`: copies the report `--copy <file>`
// to PLAYWRIGHT_JSON_OUTPUT_FILE with `{rootDir}` (the run folder's tests/e2e, as
// Playwright writes it) and `{cwd}` filled in, saves its arguments and that variable to
// `--out <file>`, and exits `--code <n>`.
const STAND_IN = `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const opt = (name) => args[args.indexOf(name) + 1];
const target = process.env.PLAYWRIGHT_JSON_OUTPUT_FILE;
const fill = (text) => text
	.replaceAll("{rootDir}", JSON.stringify(join(process.cwd(), "tests", "e2e").replaceAll("\\\\", "/")).slice(1, -1))
	.replaceAll("{cwd}", JSON.stringify(process.cwd()).slice(1, -1));
if (target) writeFileSync(target, fill(readFileSync(opt("--copy"), "utf-8")));
writeFileSync(opt("--out"), JSON.stringify({ args, target: target ?? null }));
process.exit(Number(opt("--code")));
`;

/** A Playwright test record of one project. */
const run = (projectName, status, error) => ({
	projectName,
	status,
	expectedStatus: status === "skipped" ? "skipped" : "passed",
	results: [
		{
			status: { expected: "passed", unexpected: "failed", skipped: "skipped" }[
				status
			],
			errors: error ? [{ message: error }] : [],
			...(error ? { error: { message: error } } : {}),
		},
	],
});

const spec = (title, ...tests) => ({ title, file: "login.spec.ts", tests });

/** A Playwright JSON report: `suites` under the one file suite, plus `errors`. */
const reportOf = ({ specs = [], groups = [], errors = [], file = true }) => ({
	config: { rootDir: "{rootDir}" },
	suites: file
		? [
				{
					title: "login.spec.ts",
					file: "login.spec.ts",
					specs,
					suites: groups,
				},
			]
		: [],
	errors,
	stats: {},
});

const RED = "Error: \u001b[2mexpect(\u001b[22mreceived).toBe(expected)\nmore";

/** A repository with a `web/` app and a slice adding two Playwright specs. */
const appSlice = () => {
	const repo = newRepo();
	put(repo, "web/package.json", "{}\n");
	put(repo, "web/pw.mjs", STAND_IN);
	commitAll(repo, "base");
	put(repo, "web/tests/e2e/login.spec.ts", 'test("B1: signs in", () => {});\n');
	put(repo, "web/tests/e2e/broken.spec.ts", 'import "./gone";\n');
	return { repo, commit: commitAll(repo, "slice") };
};

/** reprove-red on the slice from the top folder with `--in web`, naming `titles` (each
    `<file>::<title>` under web/tests/e2e/), the stand-in copying `report`. */
const reprove = ({ repo, commit }, { titles, report, code = 1, env = [] }) => {
	const dir = tempDir();
	const out = join(dir, "out.json");
	const copy = join(dir, "report.json");
	writeFileSync(copy, JSON.stringify(report));
	const result = runHelper(
		[
			"--commit",
			commit,
			"--in",
			"web",
			...titles.flatMap((t) => ["--test", `web/tests/e2e/${t}`]),
			...(env.length
				? env.flatMap((pair) => ["--env", pair])
				: ["--env", "PLAYWRIGHT_JSON_OUTPUT_FILE={report}"]),
			"--",
			NODE,
			join(repo, "web/pw.mjs"),
			"--copy",
			copy,
			"--out",
			out,
			"--code",
			String(code),
			"{tests}",
		],
		repo,
	);
	const recorded =
		result.status === 0 ? JSON.parse(readFileSync(out, "utf-8")) : undefined;
	return { ...result, recorded };
};

const results = (r) =>
	r.lines.filter(
		(l) => l.startsWith("test-result: ") || l.startsWith("reason: "),
	);

describe("reprove-red on a Playwright JSON report", () => {
	it(
		"buckets each named test by its title, nested and per project, with the failure's first line",
		() => {
			const report = reportOf({
				specs: [
					spec("B1: signs in", run("a", "unexpected", RED)),
					spec("B2: passes", run("a", "expected")),
					spec("B3: skipped", run("a", "skipped")),
					spec(
						"B5: mixed",
						run("a", "unexpected", "Error: no"),
						run("b", "expected"),
					),
				],
				groups: [
					{
						title: "group",
						file: "login.spec.ts",
						specs: [spec("B4: nested", run("a", "unexpected", "Error: deep"))],
						suites: [],
					},
				],
			});
			const r = reprove(appSlice(), {
				titles: [
					"login.spec.ts::B1: signs in",
					"login.spec.ts::B2: passes",
					"login.spec.ts::B3: skipped",
					"login.spec.ts::B4: nested",
					"login.spec.ts::B5: mixed",
					"login.spec.ts::B6: missing",
				],
				report,
			});
			expect.soft(r.stderr).toBe("");
			expect
				.soft(r.recorded.args.slice(-1))
				.toEqual(["tests/e2e/login.spec.ts"]);
			// A JSON report is not written into a file named as JUnit XML.
			expect.soft(r.recorded.target).toMatch(/\.report$/);
			expect.soft(r.recorded.target).not.toMatch(/\.junit\.xml$/);
			const id = (title) => `web/tests/e2e/login.spec.ts::${title}`;
			expect
				.soft(results(r))
				.toEqual([
					`test-result: failed ${id("B1: signs in")}`,
					`reason: ${id("B1: signs in")}: Error: expect(received).toBe(expected)`,
					`test-result: passed ${id("B2: passes")}`,
					`test-result: skipped ${id("B3: skipped")}`,
					`test-result: failed ${id("B4: nested")}`,
					`reason: ${id("B4: nested")}: Error: deep`,
					`test-result: mixed ${id("B5: mixed")}`,
					`test-result: not-found ${id("B6: missing")}`,
				]);
			expect.soft(lastLine(r.lines)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a title made in a loop is red when every case failed, mixed when one passed (odin#101)",
		() => {
			const failed = run("a", "unexpected", "Error: no");
			const r = reprove(appSlice(), {
				titles: [
					"login.spec.ts::B1: a ${kind} is refused",
					"login.spec.ts::B2: a ${kind} is kept",
				],
				report: reportOf({
					specs: [
						spec("B1: a big is refused", failed),
						spec("B1: a small is refused", failed),
						spec("B2: a big is kept", failed),
						spec("B2: a small is kept", run("a", "expected")),
					],
				}),
			});
			expect
				.soft(r.lines.filter((l) => l.startsWith("test-result: ")))
				.toEqual([
					"test-result: failed web/tests/e2e/login.spec.ts::B1: a ${kind} is refused",
					"test-result: mixed web/tests/e2e/login.spec.ts::B2: a ${kind} is kept",
				]);
			expect.soft(r.stderr).toBe("");
		},
		TEST_TIMEOUT,
	);

	it(
		"a spec that failed to load is failed-to-load; a named test the stopped run never reached is unavailable",
		() => {
			const report = reportOf({
				file: false,
				errors: [
					{
						message: "Error: Cannot find module './gone'\nRequire stack:",
						location: {
							file: "{cwd}/tests/e2e/broken.spec.ts",
							line: 1,
							column: 1,
						},
					},
				],
			});
			const r = reprove(appSlice(), {
				titles: ["broken.spec.ts::B7: loads", "login.spec.ts::B1: signs in"],
				report,
			});
			expect.soft(r.stderr).toBe("");
			expect
				.soft(results(r))
				.toEqual([
					"test-result: failed-to-load web/tests/e2e/broken.spec.ts::B7: loads",
					"reason: web/tests/e2e/broken.spec.ts::B7: loads: Error: Cannot find module './gone'",
					"test-result: unavailable web/tests/e2e/login.spec.ts::B1: signs in",
				]);
			expect.soft(lastLine(r.lines)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["the config", "{cwd}/playwright.config.ts", "playwright.config.ts"],
		[
			"a shared helper",
			"{cwd}/tests/e2e/helpers/auth.ts",
			"tests/e2e/helpers/auth.ts",
		],
	])(
		"a run stopped by %s failing to load is broken, naming that file, never red",
		(_, file, shown) => {
			const report = reportOf({
				file: false,
				errors: [
					{
						message: "SyntaxError: Unexpected token '}'\n  at line 3",
						location: { file, line: 3, column: 1 },
					},
				],
			});
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report,
			});
			expect.soft(r.stderr).toBe("");
			expect
				.soft(results(r))
				.toEqual([
					"test-result: unavailable web/tests/e2e/login.spec.ts::B1: signs in",
				]);
			expect
				.soft(lastLine(r.lines))
				.toBe(
					`result: broken: playwright stopped before any test: ${shown}: SyntaxError: Unexpected token '}'`,
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"a failure whose result fills only errors[] (no error) still gives its first line",
		() => {
			const onlyErrors = {
				projectName: "a",
				status: "unexpected",
				expectedStatus: "passed",
				results: [
					{
						status: "failed",
						errors: [{ message: "Error: soft check\nmore" }],
					},
				],
			};
			const report = reportOf({
				specs: [spec("B1: signs in", onlyErrors)],
			});
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report,
			});
			expect.soft(r.stderr).toBe("");
			expect
				.soft(results(r))
				.toEqual([
					"test-result: failed web/tests/e2e/login.spec.ts::B1: signs in",
					"reason: web/tests/e2e/login.spec.ts::B1: signs in: Error: soft check",
				]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a run that found no test (an error with no file) is broken, never red",
		() => {
			const report = reportOf({
				file: false,
				errors: [{ message: "Error: No tests found.\nMake sure that ..." }],
			});
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report,
			});
			expect.soft(r.stderr).toBe("");
			expect
				.soft(lastLine(r.lines))
				.toBe("result: broken: playwright ran no test: Error: No tests found.");
		},
		TEST_TIMEOUT,
	);

	it(
		"a JSON report that is not Playwright's is a broken report",
		() => {
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report: { hello: 1 },
			});
			expect
				.soft(r.lines)
				.toContain("report: broken: not a Playwright JSON report (no suites)");
			expect
				.soft(r.lines)
				.toContain(
					"test-result: unavailable web/tests/e2e/login.spec.ts::B1: signs in",
				);
		},
		TEST_TIMEOUT,
	);
});

describe("reprove-red on a test that launches an app (odin#131)", () => {
	const TITLE = "login.spec.ts::B1: signs in";
	const failing = (...messages) => ({
		projectName: "a",
		status: "unexpected",
		expectedStatus: "passed",
		results: [
			{
				status: "failed",
				error: { message: messages[0] },
				errors: messages.map((message) => ({ message })),
			},
		],
	});
	const FRAME = "\n  8 |\n> 9 |   app = await _electron.launch({ args });\n";

	it.each([
		["Electron", ["Error: electron.launch: Process failed to launch!"]],
		["a browser", ["Error: browserType.launch: Executable doesn't exist"]],
		[
			"time out in the launch",
			[
				"\u001b[31mTest timeout of 30000ms exceeded.\u001b[39m",
				"Error: electron.launch: Target page, context or browser has been closed",
			],
		],
		["time out on its line", [`Test timeout of 30000ms exceeded.${FRAME}`]],
	])(
		"an app that did not start cannot be proved here, never red: %s",
		(_name, messages) => {
			const r = reprove(appSlice(), {
				titles: [TITLE],
				report: reportOf({
					specs: [spec("B1: signs in", failing(...messages))],
				}),
			});
			expect(lastLine(r.lines)).toMatch(
				/^result: broken: cannot be proved here: the app of tests\/e2e\/login\.spec\.ts :: B1: signs in did not start \(/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["an assertion, then a launch", ["Error: no", "Error: electron.launch: x"]],
		["a plain time out", ["Test timeout of 30000ms exceeded."]],
	])(
		"a test that failed by itself stays red: %s",
		(_name, messages) => {
			const other = failing("Error: electron.launch: x");
			const r = reprove(appSlice(), {
				titles: [TITLE],
				report: reportOf({
					specs: [
						spec("B1: signs in", failing(...messages)),
						spec("B9: not named", other),
					],
				}),
			});
			expect(lastLine(r.lines)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	/** The stand-in as Playwright's own command, so nothing is launched: it writes a red
	    report and the file RAN. */
	const CLI = `const { writeFileSync } = require("node:fs");
writeFileSync(process.env.RAN, "");
const spec = { title: "B1: opens", tests: [{ status: "unexpected", results: [{ error: { message: "Error: no" } }] }] };
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify({ config: { rootDir: process.cwd() }, suites: [{ file: "e2e/a.spec.ts", specs: [spec] }] }));
process.exit(1);
`;
	const CLI_PATH = "node_modules/@playwright/test/cli.js";
	/** reprove-red on a slice adding `e2e/a.spec.ts`, which imports the app's fixture
	    `app`; `dist/` is ignored, and there in the checkout. */
	const launching = ({ app, config = "export default {};\n", command }) => {
		const repo = newRepo();
		put(repo, ".gitignore", "node_modules/\ndist/\n");
		put(repo, "package.json", '{ "main": "dist/main.cjs" }\n');
		put(repo, "playwright.config.ts", config);
		put(repo, "e2e/app.ts", app);
		commitAll(repo, "base");
		put(repo, CLI_PATH, CLI);
		put(repo, "dist/main.cjs", "");
		put(repo, "e2e/a.spec.ts", 'import "./app";\ntest("B1: opens", go);\n');
		const commit = commitAll(repo, "slice");
		const runner = command ?? [NODE, CLI_PATH, "test"];
		const marker = join(tempDir(), "ran");
		const r = runHelper(
			[
				...["--commit", commit, "--test", "e2e/a.spec.ts::B1: opens"],
				...["--link", "node_modules", "--env", `RAN=${marker}`],
				...["--env", "PLAYWRIGHT_JSON_OUTPUT_FILE={report}"],
				...["--", ...runner, "{tests}"],
			],
			repo,
		);
		return { ...r, ran: existsSync(marker) };
	};
	const launch = (args) =>
		`import { _electron } from "@playwright/test";\nimport path from "node:path";\nconst MAIN = path.join(__dirname, "..", "dist", "main.cjs");\nexport const go = () => _electron.launch({ args: [${args}] });\n`;
	const WINDOWS =
		"reprove-red: e2e/a.spec.ts launches an Electron app (in e2e/app.ts): its windows open on this desktop, on the base and again on the commit\n";

	it.each([
		["a path", '"--no-sandbox", "dist/main.cjs"'],
		["a joined path", 'path.join(__dirname, "../dist/main.cjs")'],
		["a constant", "MAIN"],
		["a folder's main", '"."'],
	])(
		"an ignored app file the copy lacks is said before anything is launched: %s",
		(_name, args) => {
			const r = launching({ app: launch(args) });
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(
				/^reprove-red: broken: cannot be proved here: e2e\/a\.spec\.ts launches dist\/main\.cjs, which git ignores, so the clean copy has none and nothing was launched; /,
			);
			expect(r.ran).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["a path built in code", { app: launch("find()") }],
		["a file git does not ignore", { app: launch('"lib/main.cjs"') }],
		[
			"a set-up that may build it",
			{
				app: launch("MAIN"),
				config: 'export default { globalSetup: "./build.ts" };\n',
			},
		],
		[
			"a command that may build it",
			{
				app: launch("MAIN"),
				command: [NODE, "-r", `./${CLI_PATH}`, "-e", "0"],
			},
		],
	])(
		"what may be there is run, its windows told first: %s",
		(_name, call) => {
			const r = launching(call);
			expect(r.ran).toBe(true);
			expect(r.stderr).toBe(WINDOWS);
			expect(lastLine(r.lines)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);
});

describe("reprove-red --env", () => {
	it.each([
		["NO_EQUALS", "--env needs <NAME>=<value>, got: NO_EQUALS"],
		["1BAD=x", "--env needs <NAME>=<value>, got: 1BAD=x"],
		[
			"GIT_DIR=x",
			"--env cannot set GIT_DIR: the runner never sees the caller's repository",
		],
	])("%s is a broken call", (pair, why) => {
		const r = reprove(appSlice(), {
			titles: ["login.spec.ts::B1: signs in"],
			report: reportOf({}),
			env: [pair],
		});
		expect.soft(r.status).toBe(2);
		expect.soft(r.stderr).toBe(`reprove-red: broken: ${why}\n`);
		expect.soft(r.stdout).toBe("");
	});

	it(
		"a {report} in an --env value promises the report a named test needs",
		() => {
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report: reportOf({
					specs: [spec("B1: signs in", run("a", "unexpected", "Error: x"))],
				}),
			});
			expect.soft(r.stderr).toBe("");
			expect.soft(r.status).toBe(0);
		},
		TEST_TIMEOUT,
	);

	it(
		"still fills {junit}, the placeholder's earlier name, so an older call keeps working",
		() => {
			const r = reprove(appSlice(), {
				titles: ["login.spec.ts::B1: signs in"],
				report: reportOf({
					specs: [spec("B1: signs in", run("a", "unexpected", "Error: x"))],
				}),
				env: ["PLAYWRIGHT_JSON_OUTPUT_FILE={junit}"],
			});
			expect.soft(r.stderr).toBe("");
			expect.soft(r.status).toBe(0);
			expect.soft(r.recorded.target).toMatch(/\.report$/);
			expect
				.soft(results(r))
				.toEqual([
					"test-result: failed web/tests/e2e/login.spec.ts::B1: signs in",
					"reason: web/tests/e2e/login.spec.ts::B1: signs in: Error: x",
				]);
		},
		TEST_TIMEOUT,
	);
});

describe("reprove-red and .odin/config.json", () => {
	it.each([
		["{ nope", /^reprove-red: broken: \.odin\/config\.json: not valid JSON/],
		[
			'{"version":1,"lanes":{}}',
			/^reprove-red: broken: \.odin\/config\.json: unknown key "lanes": it may need a newer Odin\n$/,
		],
	])(
		"a config of %s is a broken call, naming the problem",
		(text, why) => {
			const slice = appSlice();
			put(slice.repo, ".odin/config.json", text);
			const r = reprove(slice, {
				titles: ["login.spec.ts::B1: signs in"],
				report: reportOf({}),
			});
			expect.soft(r.status).toBe(2);
			expect.soft(r.stdout).toBe("");
			expect.soft(r.stderr).toMatch(why);
		},
		TEST_TIMEOUT,
	);

	// W2a S4b (degrade-distinguishes-broken): never zero-config on a dangling link.
	it(
		"a config that is a link to a missing file is a broken call",
		(ctx) => {
			const slice = appSlice();
			const why = danglingLink(join(slice.repo, ".odin", "config.json"));
			if (why) ctx.skip(why);
			const r = reprove(slice, {
				titles: ["login.spec.ts::B1: signs in"],
				report: reportOf({}),
			});
			expect.soft(r.status).toBe(2);
			expect.soft(r.stdout).toBe("");
			expect
				.soft(r.stderr)
				.toBe(
					"reprove-red: broken: .odin/config.json: is a link to a missing file\n",
				);
		},
		TEST_TIMEOUT,
	);
});
