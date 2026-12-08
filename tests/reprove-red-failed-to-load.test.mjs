// tests/reprove-red-failed-to-load.test.mjs — odin#1: a run that is not Python's, naming
// no test, whose report holds a load failure that is not the slice's import red (a
// SyntaxError, say) is `failed-to-load`, never a red: changes-required, exit 1, its load
// lines kept. A report that says the run is broken still wins. The recorder stands in
// for the runner (reprove-red-harness.mjs); the real runners are in
// tests/fixture-zoo-js-import-red.test.mjs and tests/fixture-zoo-jest.test.mjs.

import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import { cleanup, TEST_TIMEOUT } from "./fixtures/reprove-red-harness.mjs";
import {
	JS_ID,
	JS_SYNTAX_LOAD,
	JS_TEST,
	jsBucket,
	jsWholeReport,
	junit,
} from "./fixtures/reprove-red-scenarios.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";

afterEach(cleanup);

const schema = () => runOdin(["reprove-red", "--schema"]).json();

/** `odin reprove-red` on the call, its envelope checked against the schema. */
const judged = ({ repo, args }) => {
	const res = runOdin(["reprove-red", ...args], repo);
	const env = res.json();
	expect(validate(env, schema())).toEqual([]);
	return { status: res.status, env, data: env.data };
};

/** The helper's CLI lines for the call. */
const helperLines = ({ repo, args }) =>
	formatReproveRed(runReproveRed({ args, cwd: repo }))
		.trimEnd()
		.split("\n");

const LOAD_LINE = `${JS_TEST}: SyntaxError: bad (not an import of something the slice adds)`;

describe("odin#1: a whole run with a load failure that is not an import red", () => {
	it(
		"is failed-to-load: changes-required, exit 1, the load line kept, the outcome named",
		() => {
			const s = jsWholeReport(junit(JS_SYNTAX_LOAD));
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.outcome).toBe("failed-to-load");
			expect(data.load_errors).toEqual([LOAD_LINE]);
			expect(env.summary).toMatch(
				/^reprove-red failed-to-load at [0-9a-f]{12}: no named test$/,
			);
			const lines = helperLines(s);
			expect(lines).toContain(`load-error: ${LOAD_LINE}`);
			expect(lines.at(-1)).toBe("result: failed-to-load");
		},
		TEST_TIMEOUT,
	);

	// mocha-junit-reporter writes a top-level `it("adds")` as classname "adds", name
	// "adds"; jest-junit's default templates do the same with a test's title. Neither is
	// a path the run selected, so neither is a file that failed to load.
	it.each([
		["mocha-junit-reporter", "adds"],
		["jest-junit", "b1 adds"],
	])(
		"a %s failure whose classname is its title, no selected path, stays a red",
		(_, title) => {
			const failure = `<testcase classname="${title}" name="${title}"><failure message="expected 5, got 0"/></testcase>`;
			const s = jsWholeReport(junit(failure));
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.outcome).toBe("red");
			expect(data.load_errors).toEqual([]);
			expect(helperLines(s).at(-1)).toBe("result: red");
		},
		TEST_TIMEOUT,
	);

	it(
		"a Jest report that says the run is broken still wins over failed-to-load",
		() => {
			const report = JSON.stringify({
				testResults: [
					{
						name: JS_TEST,
						status: "failed",
						assertionResults: [],
						message: "  ● Test suite failed to run\n\n    SyntaxError: bad\n",
					},
				],
				runExecError: { message: "config exploded" },
			});
			const { status, env } = judged(jsWholeReport(report));
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain("jest run error: config exploded");
		},
		TEST_TIMEOUT,
	);

	it(
		"a named test in a file that failed to load keeps its bucket path: outcome red, failed-to-load bucket, changes-required",
		() => {
			const { status, env, data } = judged(jsBucket("failed-to-load"));
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.outcome).toBe("red");
			expect(data.tests).toEqual([
				expect.objectContaining({ id: JS_ID, bucket: "failed-to-load" }),
			]);
		},
		TEST_TIMEOUT,
	);
});
