// tests/fixture-zoo-flaky-red.test.mjs — fixture zoo, W3a: `odin reprove-red --repeat`
// with the real Vitest (odin's own, linked in). A test that fails on its first run and
// passes on its second (a counter file outside the scratch copy, named through `--env`)
// is `flaky` across two runs: never proven, changes-required. A test red in both runs
// stays `failed` and acceptable. The bucket rules are pinned with a stand-in runner in
// tests/reprove-red-repeat.test.mjs.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	odinIn,
	ZOO_TIMEOUT,
	zooFolder,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TEST = "tests/count.test.mjs";
const TITLE = "B1: the counter moved";
const ID = `${TEST}::${TITLE}`;

/** A test that reads the number in the file `COUNTER` names, writes it plus one, and
    fails while that number is below `passFrom`. */
const countingTest = (passFrom) =>
	[
		'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
		'import { expect, it } from "vitest";',
		`it(${JSON.stringify(TITLE)}, () => {`,
		"\tconst at = process.env.COUNTER;",
		'\tconst seen = existsSync(at) ? Number(readFileSync(at, "utf-8")) : 0;',
		"\twriteFileSync(at, String(seen + 1));",
		`\texpect(seen).toBeGreaterThanOrEqual(${passFrom});`,
		"});",
		"",
	].join("\n");

/** `odin reprove-red --repeat 2` on a slice adding the counting test, run by Vitest:
    its exit code and envelope. */
const reproveTwice = (passFrom) => {
	const repo = zooRepo();
	repo.put("README.md", "app\n");
	repo.put("package.json", '{ "name": "app", "type": "module" }\n');
	linkVitest(repo);
	repo.commit("base");
	repo.put(TEST, countingTest(passFrom));
	const candidate = repo.commit("slice");
	const counter = join(zooFolder("odin-zoo-counter-"), "count.txt");
	const res = odinIn(repo.dir, [
		"reprove-red",
		"--repeat",
		"2",
		"--commit",
		candidate,
		"--test",
		ID,
		"--link",
		"node_modules",
		"--env",
		`COUNTER=${counter}`,
		"--",
		"node",
		"node_modules/vitest/vitest.mjs",
		"run",
		"--reporter=junit",
		"--outputFile={report}",
		"{tests}",
	]);
	return { status: res.status, envelope: res.envelope() };
};

describe("W3a: --repeat with the real Vitest", () => {
	it(
		"a test that fails on its first run and passes on its second is flaky, changes-required",
		() => {
			const { status, envelope } = reproveTwice(1);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.summary).toBe(`flaky red: ${ID} red in 1/2 runs`);
			expect.soft(envelope.data?.outcome).toBe("flaky");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: ID,
					bucket: "flaky",
					reason: "red in 1/2 runs: failed, passed",
					runs: ["failed", "passed"],
					green: null,
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.repeats?.map((run) => [run.repeat, run.outcome]))
				.toEqual([
					[1, "red"],
					[2, "green"],
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"a test red in both runs stays failed, acceptable",
		() => {
			// The two runs on the base count 0 and 1, the two on the commit 2 and 3.
			const { status, envelope } = reproveTwice(2);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect.soft(status).toBe(0);
			expect.soft(envelope.data?.tests).toEqual([
				expect.objectContaining({
					id: ID,
					bucket: "failed",
					runs: ["failed", "failed"],
				}),
			]);
		},
		ZOO_TIMEOUT,
	);
});
