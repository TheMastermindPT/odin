// doctor-stacks.test.mjs — the runners check's honest text for test stacks Odin has no
// built-in runner for (Go, Rust, Bun, node --test; Jest has one since W4f B): one detail line per stack,
// saying reprove-red still works with a hand-written command tail. The lines are
// information: the runners check's status never changes because of them.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runnersCheck } from "../src/doctor-runners.ts";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import { cleanupZoo, zooRepo } from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TAIL =
	"no built-in runner yet; reprove-red still works with -- <your test command> (use {tests} for the test files and {report} for a JUnit XML report; see odin --help), and preflight needs that tail written by hand";
const line = (stack) => `${stack}: ${TAIL}`;
const ABSENT = { kind: "absent" };

/** A zoo repository holding `files` (`{ path: text }`). */
const repoWith = (files) => {
	const repo = zooRepo();
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	return repo;
};

const pkg = (body) => JSON.stringify({ name: "app", ...body });

/** The runners check of `repo`, its file list `paths`, with no Odin config. */
const runnersOf = (repo, paths) => runnersCheck(repo.dir, { paths }, ABSENT);

const stackLines = (check) =>
	(check.detail ?? []).filter((l) => l.includes("no built-in runner yet"));

const FIXTURES = [
	[
		"Go",
		"go.mod and a _test.go file",
		{ "go.mod": "module demo\n", "pkg/a_test.go": "package pkg\n" },
	],
	["Rust", "Cargo.toml", { "Cargo.toml": '[package]\nname = "demo"\n' }],
	[
		"Bun",
		"bun.lock and a bun test script",
		{
			"bun.lock": "{}\n",
			"package.json": pkg({ scripts: { test: "bun test" } }),
		},
	],
	[
		"Bun",
		"bun.lockb and a bun test script",
		{
			"bun.lockb": "",
			"package.json": pkg({ scripts: { check: "tsc && bun test --watch" } }),
		},
	],
	[
		"node --test",
		"a node --test script",
		{
			"package.json": pkg({ scripts: { test: "node --test tests/" } }),
			"tests/a.test.mjs": "",
		},
	],
];

describe("doctor runners: stacks without a built-in runner", () => {
	it.each(FIXTURES)("%s (%s) gives its one line", (stack, _why, files) => {
		const repo = repoWith(files);
		const check = runnersOf(repo, Object.keys(files));
		expect(stackLines(check)).toEqual([line(stack)]);
	});

	it.each([
		["go.mod without a _test.go file", { "go.mod": "module demo\n" }],
		// W4f B: Jest has a built-in runner now.
		[
			"a jest dependency",
			{
				"package.json": pkg({ devDependencies: { jest: "^30.0.0" } }),
				"src/a.test.js": "",
			},
		],
		[
			"a jest.config file",
			{ "package.json": pkg({}), "jest.config.ts": "export default {};\n" },
		],
		[
			"bun.lock without a bun test script",
			{ "bun.lock": "{}\n", "package.json": pkg({}) },
		],
		[
			"a bun test script without a bun lockfile",
			{ "package.json": pkg({ scripts: { test: "bun test" } }) },
		],
	])("%s gives none", (_why, files) => {
		const repo = repoWith(files);
		expect(stackLines(runnersOf(repo, Object.keys(files)))).toEqual([]);
	});

	it("a Vitest-only repository gives none, and stays ok", () => {
		const files = {
			"package.json": pkg({
				type: "module",
				scripts: { test: "vitest run" },
				devDependencies: { vitest: "^4.0.0" },
			}),
			"tests/a.test.mjs": "",
		};
		const repo = repoWith(files);
		linkVitest(repo);
		const check = runnersOf(repo, Object.keys(files));
		expect(check.status).toBe("ok");
		expect(stackLines(check)).toEqual([]);
	});

	it("the lines never change the status: Vitest plus Jest and Go stays ok", () => {
		const files = {
			"package.json": pkg({
				type: "module",
				devDependencies: { vitest: "^4.0.0", jest: "^30.0.0" },
			}),
			"tests/a.test.mjs": "",
			"go.mod": "module demo\n",
			"pkg/a_test.go": "package pkg\n",
		};
		const repo = repoWith(files);
		linkVitest(repo);
		const check = runnersOf(repo, Object.keys(files));
		expect(check.status).toBe("ok");
		expect(stackLines(check)).toEqual([line("Go")]);
	});

	it("an installed Jest is a runner the check names; next to vitest its tests are ambiguous", () => {
		const files = {
			"package.json": pkg({ devDependencies: { jest: "^30.0.0" } }),
			"tests/a.test.js": "",
		};
		const repo = repoWith(files);
		repo.put("node_modules/jest/bin/jest.js", "");
		const alone = runnersOf(repo, Object.keys(files));
		expect(alone.status).toBe("ok");
		expect(alone.summary).toBe("1 runner: jest (.)");
		linkVitest(repo);
		const both = runnersOf(repo, Object.keys(files));
		expect(both.status).toBe("problem");
		expect(both.detail).toContain(
			"ambiguous: tests/a.test.js: package.json depends on jest, and vitest can also run it",
		);
	});

	it.each([
		["not JSON", "{ SECRET-TEXT-xyz", "package.json: not valid JSON"],
		["a folder", null, "package.json: cannot be read (EISDIR)"],
	])(
		"G4: a package.json that is %s gets one line saying so, never its content, and no status change",
		(_why, text, said) => {
			const repo = repoWith({ "Cargo.toml": '[package]\nname = "demo"\n' });
			if (text === null) mkdirSync(join(repo.dir, "package.json"));
			else repo.put("package.json", text);
			const paths = ["Cargo.toml", "package.json"];
			const check = runnersOf(repo, paths);
			expect(check.status).toBe("unknown");
			expect(check.summary).toBe(
				"no test runner found: Odin cannot name a runner for a re-proof",
			);
			expect(check.detail).toEqual([said, line("Rust")]);
			expect(JSON.stringify(check)).not.toContain("SECRET-TEXT");
		},
	);

	it("with no runner found the check stays unknown, never a problem", () => {
		const files = { "Cargo.toml": '[package]\nname = "demo"\n' };
		const repo = repoWith(files);
		const check = runnersOf(repo, Object.keys(files));
		expect(check.status).toBe("unknown");
		expect(check.summary).toBe(
			"no test runner found: Odin cannot name a runner for a re-proof",
		);
		expect(stackLines(check)).toEqual([line("Rust")]);
	});
});
