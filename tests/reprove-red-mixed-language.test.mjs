// tests/reprove-red-mixed-language.test.mjs — a slice commit whose changed tests span
// Python and another language (odin#3). The named tests (`--test`) pick the runner, or
// `--language python|other` does when no test is named; the other runner's tests are
// left out of `{tests}` and the copy, each named in a `diagnostic: other runner, not
// run:` line. A mixed commit with neither is broken, its message naming both ways out.
// The node recorder stands in for pytest and vitest, so no runner needs to be installed.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	headerBody,
	lastLine,
	NODE,
	newRepo,
	put,
	RECORDER,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);

const TIMEOUT = scaled(TEST_TIMEOUT);

const PY = "tests/test_a.py";
const TS = "web/a.test.ts";
const EXS = "test/cart_test.exs";
const PY_ID = `${PY}::test_x`;
const TS_ID = `${TS}::adds`;
const MIXED =
	"reprove-red: broken: tests in Python and another language: name the tests with --test, or pick a runner with --language python|other, one call per runner";
const NAMED_MIXED =
	"reprove-red: broken: named tests in Python and another language: one call per runner";
const notRun = (path) => `diagnostic: other runner, not run: ${path}`;

/** A repository whose base holds the recorder, and a slice commit adding `files`. */
const sliceOf = (files) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	commitAll(repo, "base");
	for (const path of files) put(repo, path, "// test\n");
	return { repo, slice: commitAll(repo, "slice") };
};

/** A JUnit report in a temp folder holding `cases`; returns its path. */
const report = (cases) => {
	const path = join(tempDir(), "report.xml");
	writeFileSync(
		path,
		`<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="t">${cases}</testsuite></testsuites>`,
	);
	return path;
};

const PY_FAILS = `<testcase classname="tests.test_a" name="test_x" file="${PY}"><failure message="no"/></testcase>`;
const PY_PASSES = `<testcase classname="tests.test_a" name="test_x" file="${PY}"/>`;
const TS_FAILS = `<testcase classname="${TS}" name="adds"><failure message="no"/></testcase>`;

/** The helper on `slice` with `options` before `--`; the recorder saves what it saw in
    `out` and exits `code`, copying `copy` to `{report}` when given. */
const run = ({ repo, slice }, options, { copy, code = 1 } = {}) => {
	const out = join(tempDir(), "out.json");
	const reportArgs =
		copy === undefined ? [] : ["--copy", copy, "--junitxml={report}"];
	const result = runHelper(
		[
			"--commit",
			slice,
			...options,
			"--",
			NODE,
			"rec.mjs",
			"--out",
			out,
			...reportArgs,
			"--code",
			String(code),
			"{tests}",
		],
		repo,
	);
	const seen = () => JSON.parse(readFileSync(out, "utf-8"));
	return { ...result, seen };
};

/** The command's `{tests}` words: the recorder's arguments after `--code <n>`. */
const testsArgs = (seen) => seen.args.slice(seen.args.indexOf("--code") + 2);

describe("reprove-red on a commit with a Python test and a .ts test (odin#3)", () => {
	// `cases`: the report the run copies, if any; `ran`: the test the run takes;
	// `left`: the other runner's test; `tests`: what `{tests}` expands to.
	it.each([
		{
			label: "a named Python test",
			options: ["--test", PY_ID],
			cases: PY_FAILS,
			ran: PY,
			left: TS,
			tests: [PY_ID],
		},
		{
			label: "a named .ts test",
			options: ["--test", TS_ID],
			cases: TS_FAILS,
			ran: TS,
			left: PY,
			tests: [TS],
		},
		{
			label: "--language python, no --test,",
			options: ["--language", "python"],
			ran: PY,
			left: TS,
			tests: [PY],
		},
		{
			label: "--language other, no --test,",
			options: ["--language", "other"],
			ran: TS,
			left: PY,
			tests: [TS],
		},
	])(
		"$label runs one runner; the other test is listed as not run and not copied",
		({ options, cases, ran, left, tests }) => {
			const copy = cases === undefined ? undefined : report(cases);
			const r = run(sliceOf([PY, TS]), options, { copy });
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(headerBody(r.lines)).toEqual([`test: ${ran}`, notRun(left)]);
			expect(testsArgs(r.seen())).toEqual(tests);
			expect(Object.keys(r.seen().files)).not.toContain(left);
			if (cases !== undefined)
				expect(r.lines).toContain(`test-result: failed ${options[1]}`);
			expect(lastLine(r.lines)).toBe("result: red");
		},
		TIMEOUT,
	);

	it.each([
		["no --test and no --language", [], MIXED],
		[
			"named tests of both languages",
			["--test", PY_ID, "--test", TS_ID],
			NAMED_MIXED,
		],
		[
			"--language other with a named .py test",
			["--language", "other", "--test", PY_ID],
			"reprove-red: broken: --language other disagrees with the named tests (python)",
		],
		[
			"--language python with a named .ts test",
			["--language", "python", "--test", TS_ID],
			"reprove-red: broken: --language python disagrees with the named tests (other)",
		],
		[
			"an invalid --language",
			["--language", "ruby"],
			"reprove-red: broken: --language must be python or other",
		],
		[
			"a second --language",
			["--language", "python", "--language", "python"],
			"reprove-red: broken: --language given more than once",
		],
	])(
		"%s is a broken call that runs nothing",
		(_, options, message) => {
			const r = run(sliceOf([PY, TS]), options, { copy: report(PY_FAILS) });
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr.split(/\r?\n/)[0]).toBe(message);
		},
		TIMEOUT,
	);

	it.each([
		["python", [TS], "--language python: the slice changed no Python test"],
		[
			"other",
			[PY],
			"--language other: the slice changed no test outside Python",
		],
	])(
		"--language %s on a commit without such a test is broken, never a pass",
		(language, files, message) => {
			const r = run(sliceOf(files), ["--language", language], { code: 0 });
			expect(r.status).toBe(2);
			expect(r.stdout).toBe("");
			expect(r.stderr.split(/\r?\n/)[0]).toBe(
				`reprove-red: broken: ${message}`,
			);
		},
		TIMEOUT,
	);

	it(
		"an .exs-only slice runs under --language other, the whole-file line slice-preflight emits for it",
		() => {
			const r = run(sliceOf([EXS]), ["--language", "other"]);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(headerBody(r.lines)).toEqual([`test: ${EXS}`]);
			expect(testsArgs(r.seen())).toEqual([EXS]);
			expect(lastLine(r.lines)).toBe("result: red");
		},
		TIMEOUT,
	);

	it.each([EXS, "scripts/x.test.sh", "src/test/kotlin/FooTest.kts"])(
		"%s is a runner test outside Python: next to a Python test it makes the commit mixed, and --language python leaves it out",
		(other) => {
			const mixed = run(sliceOf([PY, other]), [], { code: 0 });
			expect(mixed.status).toBe(2);
			expect(mixed.stderr.split(/\r?\n/)[0]).toBe(MIXED);
			const python = run(sliceOf([PY, other]), ["--language", "python"]);
			expect(python.status).toBe(0);
			expect(headerBody(python.lines)).toEqual([`test: ${PY}`, notRun(other)]);
			expect(testsArgs(python.seen())).toEqual([PY]);
		},
		TIMEOUT,
	);

	it.each([
		["python", "src/a.ts"],
		["other", "src/a.ts"],
		["python", "docker-compose.test.yml"],
	])(
		"--language %s on a commit that changed no runner test in either language (%s) is no-tests, as with no --language",
		(language, file) => {
			const r = run(sliceOf([file]), ["--language", language], {
				code: 0,
			});
			expect(r.stderr).toBe("");
			expect(r.lines).not.toContain(expect.stringMatching(/^exit: /));
			expect(lastLine(r.lines)).toBe("result: no-tests");
		},
		TIMEOUT,
	);

	it(
		"the issue's repro: --expect green naming a Python test re-proves the pin, the .ts test not run",
		() => {
			const r = run(sliceOf([PY, TS]), ["--test", PY_ID, "--expect", "green"], {
				copy: report(PY_PASSES),
				code: 0,
			});
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(r.lines).toContain(notRun(TS));
			expect(testsArgs(r.seen())).toEqual([PY_ID]);
			expect(r.lines).toContain(`test-result: passed ${PY_ID}`);
			expect(lastLine(r.lines)).toBe("result: green");
		},
		TIMEOUT,
	);

	it(
		"odin reprove-red: an invalid --language is a usage error, exit 2",
		() => {
			const { repo, slice } = sliceOf([PY, TS]);
			const res = runOdin(
				[
					"reprove-red",
					"--commit",
					slice,
					"--language",
					"ruby",
					"--",
					NODE,
					"rec.mjs",
					"{tests}",
				],
				repo,
			);
			expect(res.status).toBe(2);
			const env = res.json();
			expect(env.summary).toBe("--language must be python or other");
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(
					/^usage: odin reprove-red .*\[--language python\|other\]/,
				),
			);
		},
		TIMEOUT,
	);
});
