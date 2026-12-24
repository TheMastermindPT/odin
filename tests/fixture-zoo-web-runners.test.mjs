// tests/fixture-zoo-web-runners.test.mjs — fixture zoo: a test package in a subfolder.
// A web app keeps its tests in `web/` next to its package.json, with Vitest for unit
// tests and Playwright for end-to-end specs (issue #3). Each runner starts in `web/` and
// writes its report paths from there, while a Test Contract names tests from the
// repository root. Run the way the developer runs it (`odin preflight`, then `odin
// reprove-red` with each re-proof line), each spec must get its own runner and its report
// must map back to the repository path. Also pinned here, with the real Vitest: a unit
// test that cannot load at the base because it imports a module the slice adds, read as
// the slice's import red (see the case). Vitest is the real one (odin's own install, linked
// in); Playwright is a stand-in (node-runners.mjs), since installing it and a browser
// costs minutes.

import { afterEach, describe, expect, it } from "vitest";
import {
	fakePlaywright,
	linkVitest,
	SLICE_DONE,
} from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	preflightThenReprove,
	runFor,
	ZOO_TIMEOUT,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const UNIT = "web/tests/unit/sum.test.mjs";
const E2E = "web/tests/e2e/total.spec.ts";
const UNIT_TITLE = "B1: sum adds two numbers";
const E2E_TITLE = "B2: the page shows the total";

/** A web app in `web/` whose base `sum` is a stub; the slice makes it add and adds a
    unit test and an end-to-end spec for it. */
const webApp = () => {
	const repo = zooRepo();
	repo.put("README.md", "app\n");
	repo.put("web/package.json", '{ "name": "web", "type": "module" }\n');
	repo.put("web/src/sum.mjs", "export const sum = () => 0;\n");
	linkVitest(repo, "web");
	fakePlaywright(repo, "web");
	const base = repo.commit("base");
	repo.put("web/src/sum.mjs", "export const sum = (a, b) => a + b;\n");
	repo.put(
		UNIT,
		[
			'import { expect, it } from "vitest";',
			'import { sum } from "../../src/sum.mjs";',
			`it(${JSON.stringify(UNIT_TITLE)}, () => expect(sum(1, 2)).toBe(3));`,
			"",
		].join("\n"),
	);
	repo.put(E2E, `test(${JSON.stringify(E2E_TITLE)}, async () => {});\n`);
	repo.put(`web/${SLICE_DONE}`, "");
	return { repo, base, candidate: repo.commit("slice") };
};

describe("fixture zoo: a test package in web/ with Vitest and Playwright", () => {
	it(
		"each spec gets its own runner, run from web/, and each report maps back to its repository path",
		() => {
			const app = webApp();
			const { status, preflight, runs } = preflightThenReprove(app.repo, {
				...app,
				behaviors: [
					{ id: "B1", does: "sum adds", test: UNIT_TITLE, file: UNIT },
					{ id: "B2", does: "the page shows it", test: E2E_TITLE, file: E2E },
				],
			});
			expect(status, JSON.stringify(preflight)).toBe(0);
			expect(runs).toHaveLength(2);

			const unit = runFor(runs, UNIT);
			expect
				.soft(unit.line)
				.toMatch(
					/ --in web --link node_modules -- node node_modules\/vitest\/vitest\.mjs run /,
				);
			expect
				.soft(unit.envelope.verdict, JSON.stringify(unit.envelope))
				.toBe("acceptable");
			expect.soft(unit.envelope.data?.tests).toEqual([
				{
					id: `${UNIT}::${UNIT_TITLE}`,
					bucket: "failed",
					reason: expect.stringMatching(/expected \+?0 to be 3/),
					green: "green",
					green_why: null,
				},
			]);

			const e2e = runFor(runs, E2E);
			expect
				.soft(e2e.line)
				.toMatch(
					/ --in web --link node_modules --env PLAYWRIGHT_JSON_OUTPUT_FILE=\{report\} -- node node_modules\/@playwright\/test\/cli\.js test /,
				);
			expect
				.soft(e2e.envelope.verdict, JSON.stringify(e2e.envelope))
				.toBe("acceptable");
			expect.soft(e2e.envelope.data?.tests).toEqual([
				{
					id: `${E2E}::${E2E_TITLE}`,
					bucket: "failed",
					reason: "Error: red as expected",
					green: "green",
					green_why: null,
				},
			]);
		},
		ZOO_TIMEOUT,
	);

	// With the real Vitest (the stand-in version is in tests/odin-reprove-red.test.mjs): a
	// JS test that cannot load at the base only because it imports a module the slice adds
	// is the slice's expected red, read as `failed-import` the way the Python rule reads
	// one (W3a S1; this case pinned the earlier failed-to-load and was flipped).
	it(
		"a unit test importing a module the slice adds is failed-import, red (import), acceptable",
		() => {
			const repo = zooRepo();
			repo.put("web/package.json", '{ "name": "web", "type": "module" }\n');
			linkVitest(repo, "web");
			const base = repo.commit("base");
			repo.put("web/src/mean.mjs", "export const mean = (xs) => xs[0];\n");
			repo.put(
				UNIT,
				[
					'import { expect, it } from "vitest";',
					'import { mean } from "../../src/mean.mjs";',
					`it(${JSON.stringify(UNIT_TITLE)}, () => expect(mean([3])).toBe(3));`,
					"",
				].join("\n"),
			);
			const candidate = repo.commit("slice");

			const { runs } = preflightThenReprove(repo, {
				base,
				candidate,
				behaviors: [{ id: "B1", does: "mean", test: UNIT_TITLE, file: UNIT }],
			});

			const [run] = runs;
			expect(runs).toHaveLength(1);
			expect.soft(run?.status).toBe(0);
			expect.soft(run?.envelope.verdict).toBe("acceptable");
			expect.soft(run?.envelope.data?.outcome).toBe("red (import)");
			expect.soft(run?.envelope.data?.tests).toEqual([
				{
					id: `${UNIT}::${UNIT_TITLE}`,
					bucket: "failed-import",
					reason: expect.stringContaining("src/mean.mjs"),
					green: "green",
					green_why: null,
				},
			]);
		},
		ZOO_TIMEOUT,
	);
});
