// tests/runners.test.mjs — skills/_shared/runners.mjs, the one owner of runner selection:
// for the test files of one re-proof call, which runner runs them, from which folder, and
// the runner tail of the re-proof line (`--in`, `--link`, `--` and the command). The
// preflight CLI tests (slice-preflight.test.mjs) pin the same lines end to end; these call
// the module directly on small scratch folders.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	detectRunners,
	readTestDir,
	runnerFor,
	runnerTail,
} from "../skills/_shared/runners.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A fresh folder holding `files` (`{ path: text }`). */
const folderWith = (files) => {
	const root = mkdtempSync(join(tmpdir(), "odin-runners-"));
	dirs.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
};

const VITEST_ARGS = [
	"run",
	"--reporter=junit",
	"--outputFile={report}",
	"{tests}",
];
const PYTEST_ARGS = ["-m", "pytest", "--junitxml={report}", "{tests}"];

describe("runnerTail without a config (the behaviour preflight had)", () => {
	it("a js test at the root runs with the root's vitest, linking node_modules", () => {
		const root = folderWith({ "node_modules/vitest/vitest.mjs": "" });
		expect(runnerTail(root, ["tests/a.test.mjs"])).toEqual({
			tail: [
				"--link",
				"node_modules",
				"--",
				"node",
				"node_modules/vitest/vitest.mjs",
				...VITEST_ARGS,
			],
		});
	});

	it.each(["pkg/foo_test.go", "deploy/compose.test.yml", "test/cart_test.exs"])(
		"a file no JavaScript runner can run gets none: %s",
		(path) => {
			const root = folderWith({
				"node_modules/vitest/vitest.mjs": "",
				"playwright.config.ts": 'export default { testDir: "." };\n',
				"node_modules/@playwright/test/cli.js": "",
			});
			expect(runnerTail(root, [path])).toEqual({
				why: `no runner is known for ${path}`,
			});
			const config = {
				runners: [{ match: "**", runner: "vitest", root: "" }],
			};
			expect(runnerTail(root, [path], { config })).toHaveProperty("tail");
		},
	);

	it("a py test runs with the .venv python, Scripts first", () => {
		const root = folderWith({
			".venv/bin/python": "",
			".venv/Scripts/python.exe": "",
		});
		expect(runnerTail(root, ["tests/test_a.py"])).toEqual({
			tail: [
				"--link",
				".venv",
				"--",
				".venv/Scripts/python.exe",
				...PYTEST_ARGS,
			],
		});
	});

	it("a package in a subfolder runs from it, linking its own and the hoisted node_modules", () => {
		const root = folderWith({
			"web/package.json": "{}\n",
			"web/node_modules/.modules.yaml": "",
			"node_modules/vitest/vitest.mjs": "",
		});
		expect(runnerTail(root, ["web/tests/a.test.mjs"])).toEqual({
			tail: [
				"--in",
				"web",
				"--link",
				"node_modules",
				"--link",
				"../node_modules",
				"--",
				"node",
				"../node_modules/vitest/vitest.mjs",
				...VITEST_ARGS,
			],
		});
	});

	it("no runner, or tests in two languages, gives the reason instead", () => {
		const root = folderWith({ "web/package.json": "{}\n" });
		expect(runnerTail(root, ["web/a.test.mjs"])).toEqual({
			why: "no node_modules/vitest/vitest.mjs in web or a folder above it",
		});
		expect(runnerTail(root, ["a.test.mjs", "test_a.py"])).toEqual({
			why: "tests in Python and another language",
		});
	});
});

// issue #3: in a repo with both Vitest and Playwright (often in `web/`), a Playwright spec
// got the vitest runner, which cannot load it.
const PW_TAIL = [
	"--env",
	"PLAYWRIGHT_JSON_OUTPUT_FILE={report}",
	"--",
	"node",
	"node_modules/@playwright/test/cli.js",
	"test",
	"--reporter=json",
	"{tests}",
];

/** A `web/` package with vitest and Playwright installed and `config` as its
    playwright.config.ts (none when undefined). */
const webApp = (config, more = {}) =>
	folderWith({
		"web/package.json": "{}\n",
		"web/node_modules/vitest/vitest.mjs": "",
		"web/node_modules/@playwright/test/cli.js": "",
		...(config === undefined ? {} : { "web/playwright.config.ts": config }),
		...more,
	});

const LITERAL = `import { defineConfig } from "@playwright/test";
// testDir: "./not-this-one" in a comment never counts
export default defineConfig({ testDir: "./tests/e2e", use: { baseURL: "http://localhost:3000" } });
`;

describe("runnerTail for Playwright (issue #3)", () => {
	it("a spec inside a literal testDir runs with Playwright from the config's folder, next to vitest", () => {
		const root = webApp(LITERAL);
		expect(runnerTail(root, ["web/tests/e2e/login.spec.ts"])).toEqual({
			tail: ["--in", "web", "--link", "node_modules", ...PW_TAIL],
		});
	});

	it("a test outside the literal testDir keeps vitest", () => {
		const root = webApp(LITERAL);
		expect(runnerTail(root, ["web/tests/unit/a.spec.ts"])).toEqual({
			tail: [
				"--in",
				"web",
				"--link",
				"node_modules",
				"--",
				"node",
				"node_modules/vitest/vitest.mjs",
				...VITEST_ARGS,
			],
		});
	});

	it("with no vitest, a config with no testDir, or one built in code, claims its own folder", () => {
		for (const config of [
			"export default {};\n",
			"export default { testDir: path.join(__dirname, 'e2e') };\n",
		]) {
			const root = folderWith({
				"web/package.json": "{}\n",
				"node_modules/@playwright/test/cli.js": "",
				"web/playwright.config.ts": config,
			});
			expect(runnerTail(root, ["web/e2e/a.spec.ts"])).toEqual({
				tail: [
					"--in",
					"web",
					"--link",
					"../node_modules",
					...PW_TAIL.slice(0, 4),
					"../node_modules/@playwright/test/cli.js",
					...PW_TAIL.slice(5),
				],
			});
		}
	});

	it("next to vitest, a config with no literal testDir is ambiguous and names why", () => {
		expect(
			runnerTail(webApp("export default {};\n"), ["web/e2e/a.spec.ts"]),
		).toEqual({
			ambiguous:
				"web/e2e/a.spec.ts: web/playwright.config.ts gives no testDir, and vitest can also run it",
		});
		expect(
			runnerTail(webApp("export default { testDir: dir };\n"), [
				"web/e2e/a.spec.ts",
			]),
		).toEqual({
			ambiguous:
				"web/e2e/a.spec.ts: web/playwright.config.ts builds its testDir in code, and vitest can also run it",
		});
	});

	it("the nearest config wins, and a config below a test never claims it", () => {
		const root = webApp(LITERAL, {
			"playwright.config.js": "module.exports = { testDir: 'e2e' };\n",
			"node_modules/@playwright/test/cli.js": "",
		});
		expect(runnerTail(root, ["e2e/top.spec.ts"]).tail).toContain(
			"PLAYWRIGHT_JSON_OUTPUT_FILE={report}",
		);
		expect(runnerTail(root, ["web/tests/unit/a.spec.ts"]).tail).toContain(
			"node_modules/vitest/vitest.mjs",
		);
	});

	it("one call over a Playwright spec and a vitest test names no runner and says why", () => {
		expect(
			runnerTail(webApp(LITERAL), [
				"web/tests/e2e/a.spec.ts",
				"web/tests/unit/b.test.ts",
			]),
		).toEqual({
			why: "tests for more than one runner: playwright (web), vitest",
		});
	});

	it("Playwright claimed but not installed says where it looked", () => {
		const root = folderWith({ "web/playwright.config.ts": LITERAL });
		expect(runnerTail(root, ["web/tests/e2e/a.spec.ts"])).toEqual({
			why: "no node_modules/@playwright/test/cli.js or node_modules/playwright/cli.js in web or a folder above it",
		});
	});
});

// odin#68: a second Playwright config (`playwright.proofs.config.ts`) was invisible, so its
// spec got the vitest runner. A config is found by its name or by a non-type import of
// Playwright, and one not named playwright.config.* is passed with --config.
const PROOFS = `import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "tests/proofs" });
`;
const withConfig = (name) => [
	...PW_TAIL.slice(0, 6),
	"--config",
	name,
	...PW_TAIL.slice(6),
];

describe("runnerTail for a Playwright config of another name (odin#68)", () => {
	it("B4: a spec under playwright.proofs.config.ts's testDir runs with Playwright and --config", () => {
		const root = webApp(undefined, {
			"web/playwright.proofs.config.ts": PROOFS,
		});
		expect(runnerTail(root, ["web/tests/proofs/startup.spec.ts"])).toEqual({
			tail: [
				"--in",
				"web",
				"--link",
				"node_modules",
				...withConfig("playwright.proofs.config.ts"),
			],
		});
	});

	it("B5: a config of any name counts when it imports Playwright, never by a type-only import", () => {
		const typeOnly = [
			'import type { PlaywrightTestConfig } from "@playwright/test";',
			'import { type Project } from "@playwright/test";',
			"// import { defineConfig } from '@playwright/test';",
			"export default { testDir: 'tests/proofs' };",
			"",
		].join("\n");
		for (const [config, imports] of [
			[PROOFS, true],
			[
				"const { defineConfig } = require('@playwright/test');\nmodule.exports = defineConfig({ testDir: 'tests/proofs' });\n",
				true,
			],
			[
				'import { defineConfig, type Project } from "@playwright/experimental-ct-react";\nexport default defineConfig({ testDir: "tests/proofs" });\n',
				true,
			],
			[typeOnly, false],
			[
				[
					`const note = "import { defineConfig } from '@playwright/test'";`,
					"const tip = `const { test } = require('@playwright/experimental-ct-react')`;",
					"export default { testDir: 'tests/proofs' };",
					"",
				].join("\n"),
				false,
			],
		]) {
			const root = webApp(undefined, { "web/e2e.config.ts": config });
			const { tail } = runnerTail(root, ["web/tests/proofs/a.spec.ts"]);
			expect(tail.includes("--config")).toBe(imports);
			expect(tail.includes("node_modules/vitest/vitest.mjs")).toBe(!imports);
		}
	});

	it("B6: the config whose testDir holds the spec deepest wins; the default name needs no --config", () => {
		const root = webApp(
			'export default defineConfig({ testDir: "tests" });\n',
			{ "web/playwright.proofs.config.ts": PROOFS },
		);
		expect(runnerTail(root, ["web/tests/proofs/a.spec.ts"]).tail).toEqual([
			"--in",
			"web",
			"--link",
			"node_modules",
			...withConfig("playwright.proofs.config.ts"),
		]);
		expect(runnerTail(root, ["web/tests/e2e/b.spec.ts"]).tail).toEqual([
			"--in",
			"web",
			"--link",
			"node_modules",
			...PW_TAIL,
		]);
	});

	it("B6: specs of two configs in one folder never share a call", () => {
		const root = webApp(
			'export default defineConfig({ testDir: "tests" });\n',
			{ "web/playwright.proofs.config.ts": PROOFS },
		);
		expect(
			runnerTail(root, [
				"web/tests/proofs/a.spec.ts",
				"web/tests/e2e/b.spec.ts",
			]),
		).toEqual({
			why: "tests for more than one runner: playwright (web, playwright.proofs.config.ts), playwright (web)",
		});
	});

	it("B7: two configs claiming the same folder are ambiguous and both are named", () => {
		const root = webApp(
			'export default defineConfig({ testDir: "tests" });\n',
			{
				"web/playwright.ci.config.ts":
					'export default defineConfig({ testDir: "tests" });\n',
			},
		);
		expect(runnerTail(root, ["web/tests/a.spec.ts"])).toEqual({
			ambiguous:
				"web/tests/a.spec.ts: web/playwright.ci.config.ts and web/playwright.config.ts both claim it",
			fix: "two Playwright configs claim this file: pass the one you mean",
		});
	});

	it("a vitest or vite config importing from Playwright is never a Playwright config", () => {
		for (const name of ["vitest.config.ts", "vite.config.mts"]) {
			const root = webApp(undefined, {
				[`web/${name}`]: [
					'import { devices } from "@playwright/test";',
					'export default { test: { browser: { name: devices["Desktop Chrome"] } }, testDir: "tests/proofs" };',
					"",
				].join("\n"),
			});
			expect(runnerTail(root, ["web/tests/proofs/a.spec.ts"]).tail).toContain(
				"node_modules/vitest/vitest.mjs",
			);
		}
	});

	it("B8: a named config with its testDir built in code claims its own folder", () => {
		const root = folderWith({
			"web/package.json": "{}\n",
			"web/node_modules/@playwright/test/cli.js": "",
			"web/playwright.proofs.config.ts":
				"export default { testDir: path.join(__dirname, 'proofs') };\n",
		});
		expect(runnerTail(root, ["web/proofs/a.spec.ts"]).tail).toEqual([
			"--in",
			"web",
			"--link",
			"node_modules",
			...withConfig("playwright.proofs.config.ts"),
		]);
	});

	it("detectRunners lists a config of another name with its evidence", () => {
		const root = webApp(undefined, {
			"web/playwright.proofs.config.ts": PROOFS,
			"web/vite.config.ts": 'import { defineConfig } from "vite";\n',
		});
		expect(
			detectRunners(root, [
				"web/package.json",
				"web/playwright.proofs.config.ts",
				"web/vite.config.ts",
			]).filter((entry) => entry.runner === "playwright"),
		).toEqual([
			{
				runner: "playwright",
				root: "web",
				evidence: [
					"web/playwright.proofs.config.ts",
					"testDir web/tests/proofs",
					"web/node_modules/@playwright/test/cli.js",
				],
			},
		]);
	});
});

describe("runnerTail for a second Vitest config (odin#134)", () => {
	const UNIT = 'export default { test: { include: ["src/**/*.test.ts"] } };\n';
	const MORE =
		'export default { test: { include: ["tests/**/*.{test,spec}.?(c|m)[jt]s?(x)"] } };\n';
	const FILE = "tests/more/a.test.ts";
	/** What the tail for FILE says with `configs` beside the package.json of `folder`. */
	const told = (configs, folder = "") => {
		const files = {
			"node_modules/vitest/vitest.mjs": "",
			"package.json": "{}",
		};
		const root = folderWith(
			Object.fromEntries(
				Object.entries({ ...files, ...configs }).map(([path, text]) => [
					folder + path,
					text,
				]),
			),
		);
		const path = folder + FILE;
		const { tail, note } = runnerTail(root, [path]);
		const at = tail.indexOf("--config");
		const config = at === -1 ? undefined : tail[at + 1];
		expect(runnerFor(root, path).config).toBe(config);
		return { config, note };
	};
	const NONE = { config: undefined, note: undefined };

	it.each(["", "web/"])(
		"the one other config that includes the test is passed after `run` (folder %j)",
		(folder) => {
			const configs = {
				"vitest.config.ts": UNIT,
				"vitest.more.config.ts": MORE,
				"vitest.config.e2e.ts": UNIT,
			};
			expect(told(configs, folder)).toEqual({
				config: "vitest.more.config.ts",
				note: undefined,
			});
		},
	);

	it("the config stands between `run` and the other arguments", () => {
		const root = folderWith({
			"node_modules/vitest/vitest.mjs": "",
			"vitest.config.ts": UNIT,
			"vitest.more.config.ts": MORE,
		});
		expect(runnerTail(root, [FILE]).tail.slice(-6)).toEqual([
			"run",
			"--config",
			"vitest.more.config.ts",
			...VITEST_ARGS.slice(1),
		]);
		expect(runnerTail(root, [FILE, "src/b.test.ts"])).toEqual({
			why: "tests for more than one Vitest config: vitest.more.config.ts, the default one",
		});
	});

	const EXCLUDES = (list) =>
		`export default { test: { exclude: [${list}] } }; // include: []\n`;
	it.each([
		["one config alone, whatever it says", { "vitest.config.ts": UNIT }],
		[
			"the default one includes it too",
			{
				"vitest.config.ts": "export default {};\n",
				"vitest.more.config.ts": MORE,
			},
		],
		[
			"the other one leaves it out",
			{
				"vitest.config.ts": "export default make();\n",
				"vitest.b.config.ts": UNIT,
			},
		],
	])("no config is passed and nothing is said: %s", (_name, configs) => {
		expect(told(configs)).toEqual(NONE);
	});

	it("an exclude list beside Vitest's own default takes a test out", () => {
		const list = '...configDefaults.exclude, "tests/more/**"';
		expect(
			told({
				"vite.config.js": EXCLUDES(list),
				"vitest.more.config.ts": MORE,
			}).config,
		).toBe("vitest.more.config.ts");
	});

	it.each([
		["two others include it", UNIT, { "vitest.b.config.ts": MORE }],
		["a list built in code", "export default { test: { include: globs } };\n"],
		["merged", "export default mergeConfig(base, { test: {} });\n"],
		["projects", "export default { test: { projects: [] } };\n"],
		["a spread", "export default { test: { ...base } };\n"],
		["a glob Odin does not read", UNIT.replace("src", "!(a)")],
	])("what cannot be told is said, never guessed: %s", (_name, text, more) => {
		const { config, note } = told({
			"vitest.config.ts": text,
			"vitest.more.config.ts": MORE,
			...more,
		});
		expect(config).toBeUndefined();
		expect(note).toMatch(
			/^which Vitest config holds tests\/more\/a\.test\.ts cannot be told .*vitest\.config\.ts.*vitest\.more\.config\.ts.*--config <file>/,
		);
	});
});

describe("readTestDir", () => {
	it.each([
		[
			"export default { testDir: './e2e' }",
			{ kind: "literal", value: "./e2e" },
		],
		["export default { testDir: `e2e` }", { kind: "literal", value: "e2e" }],
		["export default {}", { kind: "absent" }],
		["// testDir: 'x'\nexport default {}", { kind: "absent" }],
		["export default { testDir }", { kind: "dynamic" }],
		["export default { testDir: `${base}/e2e` }", { kind: "dynamic" }],
		[
			"export default { projects: [{ testDir: 'a' }, { testDir: 'b' }] }",
			{ kind: "dynamic" },
		],
		[
			"export default { testDir: 'a', projects: [{ testDir: 'a' }] }",
			{ kind: "literal", value: "a" },
		],
		// S2-3: a project with no testDir of its own runs from the top-level testDir,
		// else the config's folder; projects that run from different folders are dynamic.
		[
			"export default { projects: [{ name: 'smoke', testDir: './smoke' }, { name: 'e2e' }] }",
			{ kind: "dynamic" },
		],
		[
			"export default { projects: [{ name: 'e2e' }, { name: 's', testDir: \"./s\", use: { x: [1, '}]'] } }] }",
			{ kind: "dynamic" },
		],
		[
			"export default { projects: [{ testDir: './a' }, { testDir: './b' }] }",
			{ kind: "dynamic" },
		],
		[
			"export default { testDir: './e2e', projects: [{ testDir: './other' }] }",
			{ kind: "dynamic" },
		],
		[
			"export default { testDir: './e2e', projects: [{ name: 'a', testDir: './e2e' }] }",
			{ kind: "literal", value: "./e2e" },
		],
		// Playwright's own shape: one top-level testDir every project inherits.
		[
			"export default { testDir: './e2e', projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }, { name: 'firefox' },] }",
			{ kind: "literal", value: "./e2e" },
		],
		[
			"export default { projects: [{ name: 'a', testDir: './a' }, shared] }",
			{ kind: "dynamic" },
		],
	])("%s", (source, expected) => {
		expect(readTestDir(source)).toEqual(expected);
	});
});

describe("runnerTail for Playwright projects (S2-3)", () => {
	it("a spec in a project that gives no testDir, next to vitest, is ambiguous", () => {
		const root = webApp(
			"export default { projects: [{ name: 'smoke', testDir: './smoke' }, { name: 'e2e' }] };\n",
		);
		for (const path of ["web/e2e/login.spec.ts", "web/smoke/a.spec.ts"]) {
			expect(runnerTail(root, [path])).toEqual({
				ambiguous: `${path}: web/playwright.config.ts builds its testDir in code, and vitest can also run it`,
			});
		}
	});
});

// W4f B: Jest is a built-in runner: its JSON report to `{report}`, the files by path.
const JEST_TAIL = [
	"--link",
	"node_modules",
	"--",
	"node",
	"node_modules/jest/bin/jest.js",
	"--json",
	"--outputFile={report}",
	"--runTestsByPath",
	"{tests}",
];

const JEST_DEP = JSON.stringify({ devDependencies: { jest: "^30.0.0" } });

describe("runnerTail for Jest (W4f B)", () => {
	it.each([
		["a jest dependency", { "package.json": JEST_DEP }],
		[
			"a jest.config file",
			{ "package.json": "{}\n", "jest.config.ts": "export default {};\n" },
		],
	])(
		"a test under a package.json with %s and no vitest runs with Jest",
		(_why, files) => {
			const root = folderWith({
				...files,
				"node_modules/jest/bin/jest.js": "",
			});
			expect(runnerTail(root, ["tests/a.test.js"])).toEqual({
				tail: JEST_TAIL,
			});
		},
	);

	it("a package in a subfolder runs Jest from it", () => {
		const root = folderWith({
			"web/package.json": JEST_DEP,
			"web/node_modules/jest/bin/jest.js": "",
		});
		expect(runnerTail(root, ["web/tests/a.test.js"])).toEqual({
			tail: ["--in", "web", ...JEST_TAIL],
		});
	});

	it("Jest shown but not installed says where it looked", () => {
		const root = folderWith({ "package.json": JEST_DEP });
		expect(runnerTail(root, ["tests/a.test.js"])).toEqual({
			why: "no node_modules/jest/bin/jest.js at the repository root",
		});
	});

	it("Jest shown next to vitest is ambiguous and names why", () => {
		const root = folderWith({
			"package.json": JEST_DEP,
			"node_modules/jest/bin/jest.js": "",
			"node_modules/vitest/vitest.mjs": "",
		});
		expect(runnerTail(root, ["tests/a.test.js"])).toEqual({
			ambiguous:
				"tests/a.test.js: package.json depends on jest, and vitest can also run it",
		});
	});

	it("a Python test, and a package that shows no Jest, keep their runners", () => {
		const root = folderWith({
			"web/package.json": JEST_DEP,
			"web/node_modules/jest/bin/jest.js": "",
			"api/package.json": "{}\n",
			"api/node_modules/vitest/vitest.mjs": "",
		});
		expect(runnerTail(root, ["api/tests/a.test.js"]).tail).toContain(
			"node_modules/vitest/vitest.mjs",
		);
		expect(
			runnerTail(root, ["web/tests/a.test.js", "api/tests/b.test.js"]),
		).toEqual({ why: "tests for more than one runner: jest, vitest" });
	});

	it.each([
		["gives no testDir", "export default {};\n"],
		["builds its testDir in code", "export default { testDir: dir };\n"],
	])(
		"Jest next to a Playwright config that %s, with no vitest, is ambiguous, never Playwright",
		(why, config) => {
			const root = folderWith({
				"web/package.json": JEST_DEP,
				"web/node_modules/jest/bin/jest.js": "",
				"web/node_modules/@playwright/test/cli.js": "",
				"web/playwright.config.ts": config,
			});
			expect(runnerTail(root, ["web/tests/a.test.js"])).toEqual({
				ambiguous: `web/tests/a.test.js: web/playwright.config.ts ${why}, and jest can also run it`,
			});
		},
	);

	it("a Playwright config with a literal testDir keeps its specs next to Jest", () => {
		const root = folderWith({
			"web/package.json": JEST_DEP,
			"web/node_modules/jest/bin/jest.js": "",
			"web/node_modules/@playwright/test/cli.js": "",
			"web/playwright.config.ts": "export default { testDir: './e2e' };\n",
		});
		expect(runnerTail(root, ["web/e2e/a.spec.ts"]).tail).toContain(
			"node_modules/@playwright/test/cli.js",
		);
	});

	it("a config entry settles an ambiguous Jest test", () => {
		const root = folderWith({
			"package.json": JEST_DEP,
			"node_modules/jest/bin/jest.js": "",
			"node_modules/vitest/vitest.mjs": "",
		});
		const config = {
			version: 1,
			runners: [{ match: "tests/**", runner: "jest", root: "" }],
		};
		expect(runnerTail(root, ["tests/a.test.js"], { config })).toEqual({
			tail: JEST_TAIL,
		});
	});

	it("detectRunners lists a Jest project with its evidence, only when installed", () => {
		const root = folderWith({
			"web/package.json": JEST_DEP,
			"web/node_modules/jest/bin/jest.js": "",
			"api/package.json": "{}\n",
			"api/jest.config.js": "module.exports = {};\n",
		});
		expect(
			detectRunners(root, [
				"web/package.json",
				"api/package.json",
				"api/jest.config.js",
			]),
		).toEqual([
			{
				runner: "jest",
				root: "web",
				evidence: [
					"web/package.json depends on jest",
					"web/node_modules/jest/bin/jest.js",
				],
			},
		]);
	});
});

describe("detectRunners (what odin doctor reports)", () => {
	it("lists each runner with its root and evidence", () => {
		const root = webApp(LITERAL, {
			"package.json": "{}\n",
			"svc/pyproject.toml": "",
			".venv/bin/python": "",
		});
		expect(
			detectRunners(root, [
				"package.json",
				"web/package.json",
				"web/playwright.config.ts",
				"svc/pyproject.toml",
			]),
		).toEqual([
			{
				runner: "pytest",
				root: "svc",
				evidence: ["svc/pyproject.toml", ".venv/bin/python"],
			},
			{
				runner: "playwright",
				root: "web",
				evidence: [
					"web/playwright.config.ts",
					"testDir web/tests/e2e",
					"web/node_modules/@playwright/test/cli.js",
				],
			},
			{
				runner: "vitest",
				root: "web",
				evidence: ["web/package.json", "web/node_modules/vitest/vitest.mjs"],
			},
		]);
	});
});

// `.odin/config.json` "runners" overrides detection, and only picks a known runner.
describe("runnerTail with .odin/config.json runners", () => {
	const config = (...runners) => ({ version: 1, runners });

	it("an entry settles an ambiguous spec: its runner, run from its root", () => {
		const root = webApp("export default {};\n");
		const paths = ["web/e2e/a.spec.ts"];
		expect(runnerTail(root, paths).ambiguous).toBeDefined();
		expect(
			runnerTail(root, paths, {
				config: config({
					match: "web/e2e/**",
					runner: "playwright",
					root: "web",
				}),
			}),
		).toEqual({ tail: ["--in", "web", "--link", "node_modules", ...PW_TAIL] });
	});

	it("an entry can send a spec Playwright would claim to vitest; the first match wins", () => {
		const root = webApp(LITERAL);
		expect(
			runnerTail(root, ["web/tests/e2e/a.spec.ts"], {
				config: config(
					{ match: "web/tests/**", runner: "vitest", root: "web" },
					{ match: "web/**", runner: "playwright", root: "web" },
				),
			}).tail,
		).toContain("node_modules/vitest/vitest.mjs");
	});

	it("a test the entry matches outside the entry's root is a config error", () => {
		const root = webApp(LITERAL, { "api/package.json": "{}\n" });
		expect(() =>
			runnerTail(root, ["web/tests/e2e/a.spec.ts"], {
				config: config({ match: "web/**", runner: "vitest", root: "api" }),
			}),
		).toThrow(
			".odin/config.json: runners[0] matches web/tests/e2e/a.spec.ts, which is outside its root api",
		);
	});

	it("detectRunners lists each entry with the evidence that it came from the config", () => {
		const root = webApp(LITERAL);
		expect(
			detectRunners(root, [], {
				config: config({ match: "web/e2e/**", runner: "vitest", root: "web" }),
			}),
		).toEqual([
			{
				runner: "vitest",
				root: "web",
				evidence: [
					".odin/config.json runners[0]: web/e2e/**",
					"web/node_modules/vitest/vitest.mjs",
				],
			},
		]);
	});
});
