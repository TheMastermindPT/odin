// tests/reprove-red-junit-reason.test.mjs — a JUnit `<failure>`/`<error>`'s reason
// (W3a S1-8). Whether a test failed rests on the element being there, never on its text:
// an empty `<failure message=""/>` is a failed test with no reason, never a passed one,
// and never a blank `reason: <id>: ` line. A reason's ANSI colours are removed, and a
// blank message falls back to the element's decoded text.

import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	commitAll,
	NODE,
	newRepo,
	put,
	TEST_TIMEOUT,
} from "./fixtures/reprove-red-harness.mjs";

afterEach(cleanup);

const ESC = String.fromCharCode(27);
const FILE = "t/a.test.ts";

// The runner stand-in: copies the committed report to `{report}` and exits 1.
const COPIER = `import { copyFileSync } from "node:fs";
copyFileSync(process.argv[2], process.argv[3]);
process.exit(1);
`;

/** A JUnit report holding one `<testcase>` per `{ name, fault }` of `cases`. */
const junit = (cases) =>
	[
		'<?xml version="1.0"?><testsuites><testsuite name="x">',
		...cases.map(
			({ name, fault }) =>
				`<testcase classname="${FILE}" name="${name}">${fault}</testcase>`,
		),
		"</testsuite></testsuites>",
		"",
	].join("\n");

/** The result of re-proving the slice that changed FILE, naming each case of `cases`. */
const reprove = (cases) => {
	const repo = newRepo();
	put(repo, "report.mjs", COPIER);
	put(repo, "fixtures/report.xml", junit(cases));
	put(repo, FILE, "x\n");
	commitAll(repo, "base");
	put(repo, FILE, "x\ny\n");
	const commit = commitAll(repo, "slice");
	const args = [
		"--commit",
		commit,
		...cases.flatMap(({ name }) => ["--test", `${FILE}::${name}`]),
		"--",
		NODE,
		"report.mjs",
		"fixtures/report.xml",
		"{report}",
	];
	return runReproveRed({ args, cwd: repo });
};

describe("a JUnit fault's reason (S1-8)", () => {
	it(
		"an empty <failure message=''/> is failed, with no reason and no blank reason line",
		() => {
			const result = reprove([
				{ name: "empty", fault: '<failure message=""/>' },
				{ name: "blank", fault: '<failure message="   "></failure>' },
				{ name: "bare", fault: "<error/>" },
			]);
			expect(result.tests).toEqual([
				{ id: `${FILE}::empty`, bucket: "failed" },
				{ id: `${FILE}::blank`, bucket: "failed" },
				{ id: `${FILE}::bare`, bucket: "failed" },
			]);
			for (const test of result.tests) expect(test.reason ?? null).toBeNull();
			const text = formatReproveRed(result);
			expect(text).not.toMatch(/^reason: /m);
			expect(result.outcome).toBe("red");
		},
		TEST_TIMEOUT,
	);

	it(
		"removes ANSI colours from the reason; a blank message falls back to the text",
		() => {
			const result = reprove([
				{
					name: "ansi",
					fault: `<failure message="${ESC}[31mexpected 1 to be 2${ESC}[39m&#13;&#10;more">body</failure>`,
				},
				{
					name: "fallback",
					fault: `<failure message=" ">${ESC}[2mAssertionError: boom${ESC}[22m\nstack</failure>`,
				},
			]);
			expect(result.tests).toEqual([
				{ id: `${FILE}::ansi`, bucket: "failed", reason: "expected 1 to be 2" },
				{
					id: `${FILE}::fallback`,
					bucket: "failed",
					reason: "AssertionError: boom",
				},
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the first line of a CRLF reason",
		() => {
			const result = reprove([
				{
					name: "crlf",
					fault: '<failure message="">line one&#13;\nline two</failure>',
				},
				{ name: "raw", fault: "<failure>first\r\nsecond</failure>" },
			]);
			expect(result.tests).toEqual([
				{ id: `${FILE}::crlf`, bucket: "failed", reason: "line one" },
				{ id: `${FILE}::raw`, bucket: "failed", reason: "first" },
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a file whose load record has an empty message still fails to load",
		() => {
			const repo = newRepo();
			put(repo, "report.mjs", COPIER);
			put(
				repo,
				"fixtures/report.xml",
				`<?xml version="1.0"?><testsuites><testsuite name="x"><testcase classname="${FILE}" name="${FILE}"><failure message=""/></testcase></testsuite></testsuites>\n`,
			);
			put(repo, FILE, "x\n");
			commitAll(repo, "base");
			put(repo, FILE, "x\ny\n");
			const commit = commitAll(repo, "slice");
			const result = runReproveRed({
				args: [
					"--commit",
					commit,
					"--test",
					`${FILE}::never runs`,
					"--",
					NODE,
					"report.mjs",
					"fixtures/report.xml",
					"{report}",
				],
				cwd: repo,
			});
			expect(result.tests).toEqual([
				{ id: `${FILE}::never runs`, bucket: "failed-to-load" },
			]);
		},
		TEST_TIMEOUT,
	);
});
