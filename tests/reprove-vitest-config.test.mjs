// tests/reprove-vitest-config.test.mjs: `odin reprove-red` on a Vitest project whose configs
// are code, so no text tells which one holds a test (odin#134). After a run that collected
// no test in the file, Vitest itself is asked (`vitest list`), in the clean copy. Real
// Vitest, real repositories.

import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	newRepo,
	put,
	TEST_TIMEOUT,
} from "./fixtures/reprove-red-harness.mjs";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);

const TIMEOUT = scaled(TEST_TIMEOUT);
const TEST = "tests/integration/sum.test.js";
const ID = `${TEST}::adds`;
const VITEST = "node_modules/vitest/vitest.mjs";
const NONE = `the runner collected no test in ${TEST}; `;

/** A config only running it can read: a function builds its lists. */
const config = (
	...include
) => `import { configDefaults, defineConfig } from "vitest/config";
const none = [];
const project = (include) => defineConfig({
	root: import.meta.dirname,
	test: { include, exclude: [...configDefaults.exclude, ...none] },
});
export default project(${JSON.stringify(include)});
`;
const UNIT = config("src/**/*.test.js");
const INTEGRATION = config("tests/integration/**/*.test.js");

/** A repository whose slice mends `sum` and adds the test at TEST, with `configs` at the
    base and `later` on the slice's commit. */
const sliceOf = (configs, later = {}) => {
	const dir = newRepo();
	const putAll = (files) => {
		for (const [path, text] of Object.entries(files)) put(dir, path, text);
	};
	linkVitest({ dir, put: (path, text) => put(dir, path, text) });
	putAll({
		"package.json": '{ "type": "module" }\n',
		"src/sum.js": "export const sum = (a, b) => a - b;\n",
		"vitest.config.ts": UNIT,
		...configs,
	});
	commitAll(dir, "base");
	putAll({
		"src/sum.js": "export const sum = (a, b) => a + b;\n",
		[TEST]: `import { expect, it } from "vitest";
import { sum } from "../../src/sum.js";
it("adds", () => expect(sum(1, 2)).toBe(3));
it("knows nothing", () => expect(sum(0, 0)).toBe(0));
`,
		...later,
	});
	return { dir, commit: commitAll(dir, "slice") };
};

/** `odin reprove-red` of the test `id` in the slice, `own` words after `run`. */
const reprove = (
	{ dir, commit },
	{ id = ID, expected = "red", own = [] } = {},
) => {
	const words = `reprove-red --commit ${commit} --expect ${expected} --link node_modules`;
	const runner = ["--", "node", VITEST, "run", ...own];
	const report = ["--reporter=junit", "--outputFile={report}", "{tests}"];
	return runOdin(
		[...words.split(" "), "--test", id, ...runner, ...report],
		dir,
	).json();
};

const saying = (env, text) => env.diagnostics.filter((d) => d.includes(text));

describe("odin reprove-red asks Vitest which config holds the test (odin#134)", () => {
	it(
		"one config holds it: both halves run with that one, and the summary and a line name it",
		() => {
			const env = reprove(
				sliceOf({
					"vitest.integration.config.ts": INTEGRATION,
					"vitest.sum-mutation.config.ts": INTEGRATION,
					"vitest.more.config.ts": config("more/**/*.test.js"),
				}),
			);

			expect(env.verdict).toBe("acceptable");
			expect(env.data.tests).toMatchObject([
				{ id: ID, bucket: "failed", green: "green" },
			]);
			expect(env.data.runner.join(" ")).toContain(
				"vitest.mjs run --config vitest.integration.config.ts ",
			);
			expect(env.summary).toContain(
				"; ran with --config vitest.integration.config.ts",
			);
			expect(saying(env, "ran with --config")).toEqual([
				`ran with --config vitest.integration.config.ts, which holds ${TEST} by \`vitest list\`: Vitest's own config collected no test there; left out: vitest.sum-mutation.config.ts`,
			]);
			expect(saying(env, NONE)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a refactor pin asks too",
		() => {
			const env = reprove(
				sliceOf({ "vitest.integration.config.ts": INTEGRATION }),
				{ id: `${TEST}::knows nothing`, expected: "green" },
			);
			expect(env.verdict).toBe("acceptable");
			expect(env.summary).toContain(
				"; ran with --config vitest.integration.config.ts",
			);
		},
		TIMEOUT,
	);

	it(
		"several hold it: none is chosen, and the line names each with its option",
		() => {
			const env = reprove(
				sliceOf({
					"vitest.a.config.ts": INTEGRATION,
					"vitest.b.config.ts": INTEGRATION,
					"vitest.sum-mutation.config.ts": INTEGRATION,
				}),
			);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.tests).toMatchObject([{ bucket: "not-found" }]);
			expect(saying(env, NONE)).toEqual([
				`${NONE}add the config you mean after \`run\`: --config vitest.a.config.ts or --config vitest.b.config.ts`,
			]);
		},
		TIMEOUT,
	);

	it(
		"none holds it: the line of before, and a config that gives no answer is named",
		() => {
			const env = reprove(
				sliceOf({
					"vitest.more.config.ts": config("more/**/*.test.js"),
					"vitest.bad.config.ts": "throw new Error('no service here');\n",
				}),
			);
			expect(env.verdict).toBe("changes-required");
			expect(saying(env, NONE)).toEqual([
				`${NONE}if another config holds it, pass --config <file> (no answer for vitest.bad.config.ts)`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a call that names its config is taken at its word",
		() => {
			const env = reprove(
				sliceOf({ "vitest.integration.config.ts": INTEGRATION }),
				{ own: ["--config", "vitest.config.ts"] },
			);
			expect(env.verdict).toBe("changes-required");
			expect(saying(env, NONE)).toEqual([
				`${NONE}if another config holds it, pass --config <file>`,
			]);
		},
		TIMEOUT,
	);

	it(
		"the commit runs with the base's config, though another holds the test there",
		() => {
			const env = reprove(
				sliceOf(
					{ "vitest.integration.config.ts": INTEGRATION },
					{
						"vitest.integration.config.ts": config("more/**/*.test.js"),
						"vitest.config.ts": INTEGRATION,
					},
				),
			);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.tests).toMatchObject([
				{ bucket: "failed", green: "fails" },
			]);
		},
		TIMEOUT,
	);
});
