// tests/fixture-zoo-jest.test.mjs — fixture zoo: a Jest project (W4f B). A package in
// `web/` depends on jest and has no Vitest, so `odin preflight` names the Jest preset
// (`--json --outputFile={report} --runTestsByPath {tests}`) and `odin reprove-red` reads
// the JSON report Jest writes. Jest is a stand-in (node-runners.mjs fakeJest): installing
// it needs the network. A test failing at the base is `failed`; a test that cannot run at
// the base because it requires a module the slice adds is `failed-import`, red (import).

import { afterEach, describe, expect, it } from "vitest";
import { fakeJest, SLICE_DONE } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	odinIn,
	preflightThenReprove,
	runFor,
	ZOO_TIMEOUT,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TOTAL = "web/tests/total.test.js";
const CART = "web/tests/cart.test.js";
const TOTAL_TITLE = "B1: total adds the prices";
const CART_TITLE = "B2: cart holds an item";

const PRESET =
	/ --in web --link node_modules -- node node_modules\/jest\/bin\/jest\.js --json --outputFile=\{report\} --runTestsByPath /;

/** A Jest app in `web/` whose slice adds a total test, and a cart module with its test. */
const jestApp = () => {
	const repo = zooRepo();
	repo.put(
		"web/package.json",
		'{ "name": "web", "devDependencies": { "jest": "^30.0.0" } }\n',
	);
	repo.put("web/src/total.js", "exports.total = () => 0;\n");
	fakeJest(repo, "web");
	const base = repo.commit("base");
	repo.put(
		TOTAL,
		`const { total } = require("../src/total");\ntest(${JSON.stringify(TOTAL_TITLE)}, () => expect(total([1, 2])).toBe(3));\n`,
	);
	repo.put("web/src/cart.js", "exports.cart = () => [1];\n");
	repo.put(
		CART,
		`const { cart } = require("../src/cart");\ntest(${JSON.stringify(CART_TITLE)}, () => expect(cart()).toHaveLength(1));\n`,
	);
	repo.put(`web/${SLICE_DONE}`, "");
	return { repo, base, candidate: repo.commit("slice") };
};

describe("fixture zoo: a Jest project in web/ with a Playwright config", () => {
	it(
		"preflight calls the runner ambiguous and never runs the Jest tests under Playwright",
		() => {
			const repo = zooRepo();
			repo.put(
				"web/package.json",
				'{ "name": "web", "devDependencies": { "jest": "^30.0.0", "@playwright/test": "^1.50.0" } }\n',
			);
			repo.put("web/playwright.config.ts", "export default {};\n");
			repo.put(
				"web/node_modules/@playwright/test/cli.js",
				"process.exit(9);\n",
			);
			repo.put("web/src/total.js", "exports.total = () => 0;\n");
			fakeJest(repo, "web");
			const base = repo.commit("base");
			repo.put(
				TOTAL,
				`const { total } = require("../src/total");\ntest(${JSON.stringify(TOTAL_TITLE)}, () => expect(total([1, 2])).toBe(3));\n`,
			);
			const candidate = repo.commit("slice");
			const { preflight } = preflightThenReprove(repo, {
				base,
				candidate,
				behaviors: [
					{ id: "B1", does: "total adds", test: TOTAL_TITLE, file: TOTAL },
				],
			});
			const text = JSON.stringify(preflight);
			expect(text).toMatch(
				/runner ambiguous: web\/tests\/total\.test\.js: web\/playwright\.config\.ts gives no testDir, and jest can also run it/,
			);
			expect(text).not.toMatch(/@playwright\/test\/cli\.js/);
		},
		ZOO_TIMEOUT,
	);
});

describe("fixture zoo: a Jest project in web/", () => {
	it(
		"preflight names the Jest preset and reprove-red reads its JSON report",
		() => {
			const app = jestApp();
			const { status, preflight, runs } = preflightThenReprove(app.repo, {
				...app,
				behaviors: [
					{ id: "B1", does: "total adds", test: TOTAL_TITLE, file: TOTAL },
					{ id: "B2", does: "cart holds", test: CART_TITLE, file: CART },
				],
			});
			expect(status, JSON.stringify(preflight)).toBe(0);
			expect(runs).toHaveLength(2);

			const total = runFor(runs, TOTAL);
			expect.soft(total.line).toMatch(PRESET);
			expect
				.soft(total.envelope.verdict, JSON.stringify(total.envelope))
				.toBe("acceptable");
			expect.soft(total.envelope.data?.outcome).toBe("red");
			expect.soft(total.envelope.data?.tests).toEqual([
				{
					id: `${TOTAL}::${TOTAL_TITLE}`,
					bucket: "failed",
					reason: "Error: red as expected",
					green: "green",
					green_why: null,
				},
			]);

			const cart = runFor(runs, CART);
			expect.soft(cart.line).toMatch(PRESET);
			expect.soft(cart.envelope.data?.outcome).toBe("red (import)");
			expect.soft(cart.envelope.data?.tests).toEqual([
				{
					id: `${CART}::${CART_TITLE}`,
					bucket: "failed-import",
					reason: "Cannot find module '../src/cart' from 'tests/cart.test.js'",
					green: "green",
					green_why: null,
				},
			]);
		},
		ZOO_TIMEOUT,
	);
});

describe("odin#1: a whole-file Jest run (no --test) with a SyntaxError test file", () => {
	it(
		"is failed-to-load, changes-required, exit 1, its load line kept",
		() => {
			const repo = zooRepo();
			repo.put("web/package.json", '{ "name": "web" }\n');
			fakeJest(repo, "web");
			repo.commit("base");
			repo.put(TOTAL, `test(${JSON.stringify(TOTAL_TITLE)}, () => {\n`);
			const candidate = repo.commit("slice");
			const res = odinIn(repo.dir, [
				"reprove-red",
				"--commit",
				candidate,
				"--in",
				"web",
				"--link",
				"node_modules",
				"--",
				"node",
				"node_modules/jest/bin/jest.js",
				"--json",
				"--outputFile={report}",
				"--runTestsByPath",
				"{tests}",
			]);
			const envelope = res.envelope();
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(res.status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					expect.stringMatching(
						/^web\/tests\/total\.test\.js: SyntaxError: .* \(not an import of something the slice adds\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);
});
