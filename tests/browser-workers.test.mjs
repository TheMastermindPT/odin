// tests/browser-workers.test.mjs: how many Playwright workers `odin reprove-red` starts when
// nobody chose a number. The computer's figures are handed in (src/browser-workers.ts), the
// configs are files of a temp folder (playwright-workers.mjs), and a stand-in takes
// Playwright's place in a whole proof, so no browser starts.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withBrowserWorkers } from "../skills/_shared/playwright-workers.mjs";
import { openReprove } from "../skills/_shared/reprove-red.mjs";
import { browserLimit } from "../src/browser-workers.ts";
import {
	cleanup,
	commitAll,
	newRepo,
	put,
	RECORDER,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { junit } from "./fixtures/reprove-red-scenarios.mjs";

afterEach(cleanup);

const GB = 1024 ** 3;

describe("the number of browser workers", () => {
	/** The limit on a computer with `threads` and `free` GB (null: not measured). */
	const limitOf = ({ threads = 12, free, env = {} }) =>
		browserLimit({
			env,
			threads,
			memory: () => (free === null ? null : free * GB),
		});
	const inRun = (workers) => ({
		ODIN_RUN_WORKERS: `PYTEST_XDIST_AUTO_NUM_WORKERS=${workers}`,
		PYTEST_XDIST_AUTO_NUM_WORKERS: String(workers),
	});

	it.each([
		["enough memory", { free: 20 }],
		["just enough memory", { free: 7 }],
		["memory that cannot be measured", { free: null }],
		["one worker already, and no memory", { threads: 2, free: 0.2 }],
		["a share above the default", { threads: 4, free: 20, env: inRun(4) }],
	])("%s: Playwright's own default stays", (_name, at) => {
		expect(limitOf(at)).toBeNull();
	});

	it.each([
		["little memory", { free: 3.39 }, 2, "3.3 GB of memory is free"],
		["almost none", { free: 0.5 }, 1, "0.5 GB of memory is free"],
		[
			"the share of a run of odin",
			{ free: 20, env: inRun(4) },
			4,
			"that is the share of a test run inside odin run",
		],
		[
			"less memory than that share",
			{ free: 3.3, env: inRun(4) },
			2,
			"3.3 GB of memory is free",
		],
	])("%s: fewer, and the line says why", (_name, at, workers, why) => {
		expect(limitOf(at)).toEqual({
			workers,
			said: `ran with ${workers} browser worker${workers === 1 ? "" : "s"}: ${why}; set "workers" in the Playwright config to choose yourself`,
		});
	});
});

describe("which commands get a number", () => {
	const CLI = "node_modules/@playwright/test/cli.js";
	const LIMIT = { workers: 2, said: "ran with 2" };
	/** The words a command becomes in a folder that holds `files`. */
	const wordsIn = (files, command) => {
		const dir = tempDir();
		for (const [path, text] of Object.entries(files)) put(dir, path, text);
		return withBrowserWorkers(command, dir, LIMIT);
	};
	const run = (...more) => ["node", CLI, "test", ...more, "e2e/a.spec.ts"];
	const config = (body, head = "") =>
		`import { defineConfig, devices } from "@playwright/test";\n${head}export default defineConfig({ ${body} });\n`;
	const SILENT = config("use: { ...devices['Desktop Chrome'] }");

	it.each([
		["no config", {}, run()],
		[
			"a config that says nothing of it",
			{ "playwright.config.ts": SILENT },
			run(),
		],
		[
			"a comment that speaks of workers",
			{ "playwright.config.ts": `// workers: later\n${SILENT}` },
			run(),
		],
		[
			"another config than the one named",
			{
				"playwright.config.ts": config("workers: 1"),
				"ci.config.ts": SILENT,
			},
			run("--config", "ci.config.ts"),
		],
		["npx playwright test", {}, ["npx", "playwright", "test", "e2e/a.spec.ts"]],
	])("%s: the number goes in after `test`", (_name, files, command) => {
		const at = command.indexOf("test") + 1;
		expect(wordsIn(files, command)).toEqual({
			args: command.toSpliced(at, 0, "--workers=2"),
			said: "ran with 2",
		});
	});

	it.each([
		["--workers 3", {}, run("--workers", "3")],
		["--workers=50%", {}, run("--workers=50%")],
		["-j 3", {}, run("-j", "3")],
		["-j=3", {}, run("-j=3")],
		[
			"a config with workers",
			{ "playwright.config.ts": config("workers: 1") },
			run(),
		],
		[
			"a config with workers in code",
			{
				"playwright.config.ts": config(
					"workers: process.env.CI ? 1 : undefined",
				),
			},
			run(),
		],
		[
			"a config named with = that sets them",
			{ "ci.config.ts": config("workers: 1") },
			run("--config=ci.config.ts"),
		],
		[
			"a file the config imports sets them",
			{
				"playwright.config.ts": config(
					"...base",
					'import { base } from "./e2e/base";\n',
				),
				"e2e/base.ts": "export const base = { workers: 1 };\n",
			},
			run(),
		],
		[
			"settings out of a package, which are not read",
			{
				"playwright.config.ts": config(
					"...preset",
					'import { preset } from "@example/preset";\n',
				),
			},
			run(),
		],
		["a config that is not there", {}, run("-c", "gone.config.ts")],
		[
			"Vitest",
			{},
			["node", "node_modules/vitest/vitest.mjs", "run", "a.test.ts"],
		],
		["pytest", {}, ["python", "-m", "pytest", "tests/test_a.py::test_x"]],
		["a script that is not Playwright", {}, ["npm", "test", "a.spec.ts"]],
	])("%s: the command stays as it is", (_name, files, command) => {
		expect(wordsIn(files, command)).toEqual({ args: command });
	});
});

describe("in a whole proof", () => {
	const ID = "e2e/a.spec.ts::b1 opens";
	const CLI = "pw/playwright/cli.js";

	/** The proof of a slice that adds a spec, and `later` to the commit, with what its base
	    and its commit ran. */
	const proofOf = ({ later = {}, options = [], limit }) => {
		const repo = newRepo();
		const files = {
			"package.json": '{ "type": "module" }\n',
			[CLI]: RECORDER,
			"failed.xml": junit(
				'<testcase classname="e2e/a.spec.ts" name="b1 opens"><failure message="no"/></testcase>',
			),
		};
		for (const [path, text] of Object.entries(files)) put(repo, path, text);
		commitAll(repo, "base");
		put(repo, "e2e/a.spec.ts", 'test("b1 opens", () => {});\n');
		put(
			repo,
			"slice-green.xml",
			junit('<testcase classname="e2e/a.spec.ts" name="b1 opens"/>'),
		);
		for (const [path, text] of Object.entries(later)) put(repo, path, text);
		const commit = commitAll(repo, "slice");
		const proof = openReprove({
			args: [
				...["--commit", commit, "--test", ID, ...options, "--"],
				...[process.execPath, CLI, "test", "--junitxml={report}"],
				...["--copy", join(repo, "failed.xml"), "--code", "1", "{tests}"],
			],
			cwd: repo,
			browserLimit: limit,
		});
		return { red: proof.red(), green: proof.green() };
	};
	const workersIn = ({ runner }) =>
		runner.filter((word) => word.startsWith("--workers"));

	it(
		"the base, the commit and each repeat get one number, and one line says so",
		() => {
			const { red, green } = proofOf({
				options: ["--repeat", "2"],
				limit: { workers: 2, said: "ran with 2" },
			});
			expect(red.outcome).toBe("red");
			expect(green.outcome).toBe("green");
			expect(workersIn(red)).toEqual(["--workers=2"]);
			expect(workersIn(green)).toEqual(["--workers=2"]);
			expect(red.diagnostics).toEqual(["diagnostic: ran with 2"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a config that the slice's commit adds keeps its own number there",
		() => {
			const { red, green } = proofOf({
				later: { "playwright.config.js": "export default { workers: 1 };\n" },
				limit: { workers: 2, said: "ran with 2" },
			});
			expect(workersIn(red)).toEqual(["--workers=2"]);
			expect(workersIn(green)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"no limit: nothing is added and nothing is said",
		() => {
			const { red, green } = proofOf({ limit: null });
			expect([...workersIn(red), ...workersIn(green)]).toEqual([]);
			expect(red.diagnostics).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});
