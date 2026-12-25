// tests/fixture-zoo-js-import-red.test.mjs — fixture zoo, W3a S1: the JS/TS import red
// and JS support code, with the real runners. A Vitest or Playwright spec that cannot
// load at the base only because it imports a module the slice adds is the slice's
// expected red (`failed-import`, `red (import)`, acceptable); every other load failure
// stays `failed-to-load` with its reason (B1, B2). A JS/TS code file under a fixture, e2e
// or mock folder that is not a test and not under `__mocks__/` is support code: it runs
// at its base version and is named (B3). Vitest is odin's own, linked in; Playwright is
// the real one from the zoo's cache (node-runners.mjs), each Playwright case skipping,
// naming why, when it cannot be installed. Message forms no real runner here writes
// are pinned in tests/js-import-red.test.mjs.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	linkPlaywright,
	linkVitest,
	realPlaywright,
} from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	odinIn,
	preflightThenReprove,
	runFor,
	ZOO_TIMEOUT,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const under = (folder, path) => (folder ? `${folder}/${path}` : path);

/** A JS app (in `folder`, "" for the root) with Vitest linked in: a base commit holding
    `base`, then a slice commit writing `slice` and deleting `drop`. */
const jsSlice = ({ base = {}, slice = {}, drop = [], folder = "" }) => {
	const repo = zooRepo();
	repo.put("README.md", "app\n");
	repo.put(
		under(folder, "package.json"),
		'{ "name": "app", "type": "module" }\n',
	);
	linkVitest(repo, folder);
	for (const [path, text] of Object.entries(base)) repo.put(path, text);
	const baseSha = repo.commit("base");
	for (const [path, text] of Object.entries(slice)) repo.put(path, text);
	for (const path of drop) rmSync(join(repo.dir, ...path.split("/")));
	return { repo, base: baseSha, candidate: repo.commit("slice") };
};

const VITEST = [
	"node",
	"node_modules/vitest/vitest.mjs",
	"run",
	"--reporter=junit",
	"--outputFile={report}",
	"{tests}",
];

/** `odin reprove-red` on the slice with the real Vitest, naming `tests` and overlaying
    `support` (odin#6): its exit code and envelope. */
const reprove = ({ repo, candidate }, tests, { folder, support = [] } = {}) => {
	const res = odinIn(repo.dir, [
		"reprove-red",
		"--commit",
		candidate,
		...tests.flatMap((id) => ["--test", id]),
		...support.flatMap((path) => ["--support", path]),
		...(folder ? ["--in", folder] : []),
		"--link",
		"node_modules",
		"--",
		...VITEST,
	]);
	return { status: res.status, envelope: res.envelope() };
};

/** A Vitest test file importing `imports` (lines) and running `body` as test `title`. */
const testFile = (imports, title, body) =>
	[
		'import { expect, it } from "vitest";',
		...imports,
		`it(${JSON.stringify(title)}, () => { ${body} });`,
		"",
	].join("\n");

const CART_TEST = "tests/cart.test.ts";
const CART_TITLE = "B1: the cart counts";
const CART_ID = `${CART_TEST}::${CART_TITLE}`;
const IMPORTS_CART = testFile(
	['import { cart } from "../src/cart";'],
	CART_TITLE,
	"expect(cart).toBe(1);",
);
const NOT_OVERLAID = (path) =>
	`not overlaid: ${path} (not a test file: support code runs at its base version)`;

/** A vitest.config.ts mapping the `@/` alias to `src/`. */
const ALIAS_CONFIG = [
	'import { fileURLToPath } from "node:url";',
	'export default { resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } } };',
	"",
].join("\n");

/** The slice of example 1: a test importing `../src/cart`, the slice adding
    `src/cart.ts`, plus `slice`. */
const cartSlice = ({ base = {}, slice = {} } = {}) =>
	jsSlice({
		base,
		slice: {
			"src/cart.ts": "export const cart = 1;\n",
			[CART_TEST]: IMPORTS_CART,
			...slice,
		},
	});

describe("W3a S1: a Vitest spec importing a module the slice adds is red (import) (B1)", () => {
	it(
		"example 1: through odin preflight, failed-import, red (import), acceptable, the added file named",
		() => {
			const app = cartSlice();
			const { runs } = preflightThenReprove(app.repo, {
				...app,
				behaviors: [
					{
						id: "B1",
						does: "the cart counts",
						test: CART_TITLE,
						file: CART_TEST,
					},
				],
			});
			const { status, envelope } = runFor(runs, CART_TEST);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect.soft(status).toBe(0);
			expect.soft(envelope.data?.outcome).toBe("red (import)");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: CART_ID,
					bucket: "failed-import",
					reason: expect.stringMatching(
						/^Cannot find module '\.\.\/src\/cart' imported from /,
					),
					green: "green",
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					expect.stringMatching(
						/^tests\/cart\.test\.ts: Cannot find module '\.\.\/src\/cart' imported from .+ \(the slice adds src\/cart\.ts\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"a mixed run: an import red, a failed assertion, a test that passes and one that fails on the commit too are each judged alone",
		() => {
			const OLD = "tests/old.test.ts";
			const oldTest = [
				'import { expect, it } from "vitest";',
				'import { old } from "../src/old";',
				'it("B2: is two", () => { expect(old).toBe(2); });',
				'it("B3: is positive", () => { expect(old > 0).toBe(true); });',
				'it("B4: is nine", () => { expect(old).toBe(9); });',
				"",
			].join("\n");
			const app = cartSlice({
				base: { "src/old.ts": "export const old = 1;\n" },
				slice: { "src/old.ts": "export const old = 2;\n", [OLD]: oldTest },
			});
			const ids = ["B2: is two", "B3: is positive", "B4: is nine"].map(
				(title) => `${OLD}::${title}`,
			);
			const { envelope } = reprove(app, [CART_ID, ...ids]);
			expect(
				envelope.data?.tests.map((t) => [t.bucket, t.green]),
				JSON.stringify(envelope),
			).toEqual([
				["failed-import", "green"],
				["failed", "green"],
				["passed", null],
				["failed", "fails"],
			]);
			expect(envelope.verdict).toBe("changes-required");
			expect(envelope.data?.green).toMatchObject({ state: "fails", exit: 1 });
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 12: a directory import of an added src/cart/index.ts is failed-import",
		() => {
			const app = jsSlice({
				slice: {
					"src/cart/index.ts": "export const cart = 1;\n",
					[CART_TEST]: IMPORTS_CART,
				},
			});
			const { status, envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.tests?.[0]?.bucket, JSON.stringify(envelope))
				.toBe("failed-import");
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toMatch(/\(the slice adds src\/cart\/index\.ts\)$/);
			expect.soft(status).toBe(0);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 16: a .js specifier pointing at an added .ts is failed-import",
		() => {
			const app = jsSlice({
				slice: {
					"src/cart.ts": "export const cart = 1;\n",
					[CART_TEST]: testFile(
						['import { cart } from "../src/cart.js";'],
						CART_TITLE,
						"expect(cart).toBe(1);",
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toMatch(/\(the slice adds src\/cart\.ts\)$/);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 15: --in web, web/tests/a.test.ts importing ../src/a that the slice adds as web/src/a.ts, through odin preflight",
		() => {
			const file = "web/tests/a.test.ts";
			const title = "B1: a is one";
			const app = jsSlice({
				folder: "web",
				slice: {
					"web/src/a.ts": "export const a = 1;\n",
					[file]: testFile(
						['import { a } from "../src/a";'],
						title,
						"expect(a).toBe(1);",
					),
				},
			});
			const { runs } = preflightThenReprove(app.repo, {
				...app,
				behaviors: [{ id: "B1", does: "a", test: title, file }],
			});
			const { line, envelope } = runFor(runs, file);
			expect.soft(line).toMatch(/ --in web --link node_modules -- /);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: `${file}::${title}`,
					bucket: "failed-import",
					reason: expect.any(String),
					green: "green",
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toMatch(
					/^web\/tests\/a\.test\.ts: .* \(the slice adds web\/src\/a\.ts\)$/,
				);
		},
		ZOO_TIMEOUT,
	);

	/** The cart test in a file that also mocks another module, with the `vi` call `mock`:
	    Vitest then writes the missing module's path from the Vite root. */
	const mocking = (mock, spec = "../src/cart") =>
		[
			'import { expect, it, vi } from "vitest";',
			`import { cart } from ${JSON.stringify(spec)};`,
			`vi.${mock}("../src/rate", () => ({ rate: 2 }));`,
			`it(${JSON.stringify(CART_TITLE)}, () => { expect(cart).toBe(1); });`,
			"",
		].join("\n");
	const RATE = "export const rate = 1;\n";
	const CART = "export const cart = 1;\n";
	/** A slice adding `cart` in `folder`, its test calling `vi.<mock>`. */
	const mockingSlice = (mock, { folder = "", spec, base = {} } = {}) =>
		jsSlice({
			folder,
			base: { [under(folder, "src/rate.ts")]: RATE, ...base },
			slice: {
				[under(folder, "src/cart.ts")]: CART,
				[under(folder, CART_TEST)]: mocking(mock, spec),
			},
		});

	it.each(["mock", "doMock"])(
		"a spec that calls vi.%s too is failed-import: the path Vitest writes from the Vite root is read",
		(mock) => {
			const { status, envelope } = reprove(mockingSlice(mock), [CART_ID]);
			expect
				.soft(envelope.data?.load_errors, JSON.stringify(envelope))
				.toEqual([
					expect.stringMatching(
						/^tests\/cart\.test\.ts: Cannot find module '\/src\/cart' imported from .+ \(the slice adds src\/cart\.ts\)$/,
					),
				]);
			expect.soft(envelope.data?.tests?.[0]?.bucket).toBe("failed-import");
			expect.soft(envelope.verdict).toBe("acceptable");
			expect.soft(status).toBe(0);
		},
		ZOO_TIMEOUT,
	);

	it(
		"a spec that mocks, in the subfolder --in names, is failed-import",
		() => {
			const app = mockingSlice("mock", { folder: "web" });
			const id = `web/${CART_ID}`;
			const { envelope } = reprove(app, [id], { folder: "web" });
			expect
				.soft(envelope.data?.load_errors?.[0], JSON.stringify(envelope))
				.toMatch(
					/Cannot find module '\/src\/cart' .* \(the slice adds web\/src\/cart\.ts\)$/,
				);
			expect.soft(envelope.verdict).toBe("acceptable");
		},
		ZOO_TIMEOUT,
	);

	it.each([
		["mocks", "mock"],
		["mocks nothing", undefined],
	])(
		"a config at the top whose root is a subfolder, run from the top: a spec that %s is failed-import",
		(_name, mock) => {
			const file = `app/${CART_TEST}`;
			const app = jsSlice({
				base: {
					"vitest.config.ts": 'export default { root: "app" };\n',
					"app/src/rate.ts": RATE,
				},
				slice: {
					"app/src/cart.ts": CART,
					[file]: mock === undefined ? IMPORTS_CART : mocking(mock),
				},
			});
			const { envelope } = reprove(app, [`${file}::${CART_TITLE}`]);
			expect
				.soft(envelope.data?.load_errors?.[0], JSON.stringify(envelope))
				.toMatch(/ \(the slice adds app\/src\/cart\.ts\)$/);
			expect.soft(envelope.data?.tests?.[0]?.bucket).toBe("failed-import");
			expect.soft(envelope.verdict).toBe("acceptable");
		},
		ZOO_TIMEOUT,
	);

	it(
		"a misspelt import in a spec that mocks stays failed-to-load, though Vite's cut path names the added file",
		() => {
			const app = mockingSlice("mock", { spec: "../../src/cart" });
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.load_errors?.[0], JSON.stringify(envelope))
				.toMatch(
					/Cannot find module '\/src\/cart' .* \(path escapes the repository: \.\.\/\.\.\/src\/cart\)$/,
				);
			expect.soft(envelope.data?.tests?.[0]?.bucket).toBe("failed-to-load");
			expect.soft(envelope.verdict).toBe("changes-required");
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 4 (already true, pinned): a missing named export from an existing file is a TypeError, failed, acceptable",
		() => {
			const app = jsSlice({
				base: { "src/cart.ts": "export const cart = 1;\n" },
				slice: {
					"src/cart.ts":
						"export const cart = 1;\nexport const newFn = () => 2;\n",
					[CART_TEST]: testFile(
						['import { newFn } from "../src/cart";'],
						CART_TITLE,
						"expect(newFn()).toBe(2);",
					),
				},
			});
			const { status, envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect.soft(status).toBe(0);
			expect.soft(envelope.data?.outcome).toBe("red");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: CART_ID,
					bucket: "failed",
					// Vitest's JUnit message attribute: `TypeError: (0 , …).newFn is not a
					// function` without its `TypeError:` prefix.
					reason: expect.stringMatching(/newFn is not a function$/),
					green: "green",
					green_why: null,
				},
			]);
			expect.soft(envelope.data?.load_errors).toEqual([]);
		},
		ZOO_TIMEOUT,
	);
});

describe("W3a S1: every other Vitest load failure stays failed-to-load, its reason named (B2)", () => {
	/** The one named test's bucket and the run's load errors, with the verdict. */
	const judged = (app) => {
		const { status, envelope } = reprove(app, [CART_ID]);
		return {
			status,
			envelope,
			bucket: envelope.data?.tests?.[0]?.bucket,
			loadErrors: envelope.data?.load_errors ?? [],
		};
	};

	it(
		"example 2: a candidate of the module exists at the base (src/cart.cts, which Vite does not try): exists at the base",
		() => {
			const run = judged(
				cartSlice({ base: { "src/cart.cts": "export const cart = 0;\n" } }),
			);
			expect
				.soft(run.bucket, JSON.stringify(run.envelope))
				.toBe("failed-to-load");
			expect.soft(run.envelope.verdict).toBe("changes-required");
			expect.soft(run.status).toBe(1);
			expect
				.soft(run.loadErrors)
				.toEqual([
					expect.stringMatching(/\(exists at the base: src\/cart\.cts\)$/),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 3: a missing package (zod) is failed-to-load: missing package",
		() => {
			const run = judged(
				cartSlice({
					slice: {
						[CART_TEST]: testFile(
							['import { z } from "zod";'],
							CART_TITLE,
							"expect(z).toBe(1);",
						),
					},
				}),
			);
			expect
				.soft(run.bucket, JSON.stringify(run.envelope))
				.toBe("failed-to-load");
			expect.soft(run.envelope.verdict).toBe("changes-required");
			expect
				.soft(run.loadErrors)
				.toEqual([
					expect.stringMatching(
						/^tests\/cart\.test\.ts: Cannot find package 'zod' imported from .+ \(missing package 'zod'\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 5: a syntax error in the spec is failed-to-load: not an import",
		() => {
			const run = judged(
				cartSlice({
					slice: { [CART_TEST]: `it(${JSON.stringify(CART_TITLE)}, () => {\n` },
				}),
			);
			expect
				.soft(run.bucket, JSON.stringify(run.envelope))
				.toBe("failed-to-load");
			expect.soft(run.envelope.verdict).toBe("changes-required");
			expect
				.soft(run.loadErrors)
				.toEqual([
					expect.stringMatching(
						/^tests\/cart\.test\.ts: .* \(not an import of something the slice adds\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 6: a raw @/cart alias (Vitest names it as a package even with the alias configured) is failed-to-load with the alias diagnostic",
		() => {
			const run = judged(
				cartSlice({
					base: {
						"vitest.config.ts": ALIAS_CONFIG,
					},
					slice: {
						[CART_TEST]: testFile(
							['import { cart } from "@/cart";'],
							CART_TITLE,
							"expect(cart).toBe(1);",
						),
					},
				}),
			);
			expect
				.soft(run.bucket, JSON.stringify(run.envelope))
				.toBe("failed-to-load");
			expect.soft(run.envelope.verdict).toBe("changes-required");
			expect
				.soft(run.loadErrors[0])
				.toContain(
					"(unresolved specifier '@/cart' (alias or missing package; only relative or scratch-local paths prove import red))",
				);
		},
		ZOO_TIMEOUT,
	);
});

describe("W3a S1: per-file judging in a run of several spec files", () => {
	const OK_TEST = "tests/ok.test.ts";
	const OK_TITLE = "B2: one is one";

	it(
		"example 13: one spec failed-import and another passed: changes-required, the red-elsewhere diagnostic",
		() => {
			const app = cartSlice({
				slice: { [OK_TEST]: testFile([], OK_TITLE, "expect(1).toBe(1);") },
			});
			const { status, envelope } = reprove(app, [
				CART_ID,
				`${OK_TEST}::${OK_TITLE}`,
			]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("red (import)");
			expect
				.soft(envelope.data?.tests?.map(({ bucket }) => bucket))
				.toEqual(["failed-import", "passed"]);
			expect
				.soft(envelope.diagnostics)
				.toContain(
					`result: red (import) is the whole run's; these named tests passed or were skipped, so they are not re-proved red: ${OK_TEST}::${OK_TITLE}`,
				);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 14: an import red and a syntax error: per-file buckets, outcome red, changes-required, each file named with its reason",
		() => {
			const BROKEN = "tests/broken.test.ts";
			const app = cartSlice({
				slice: { [BROKEN]: `it(${JSON.stringify(OK_TITLE)}, () => {\n` },
			});
			const { status, envelope } = reprove(app, [
				CART_ID,
				`${BROKEN}::${OK_TITLE}`,
			]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("red");
			expect
				.soft(envelope.data?.tests?.map(({ bucket }) => bucket))
				.toEqual(["failed-import", "failed-to-load"]);
			expect
				.soft([...(envelope.data?.load_errors ?? [])].sort())
				.toEqual([
					expect.stringMatching(
						/^tests\/broken\.test\.ts: .* \(not an import of something the slice adds\)$/,
					),
					expect.stringMatching(
						/^tests\/cart\.test\.ts: .* \(the slice adds src\/cart\.ts\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 18: a typo'd --test name in a file that loaded is not-found, never unavailable, beside an import red",
		() => {
			const app = cartSlice({
				slice: { [OK_TEST]: testFile([], OK_TITLE, "expect(1).toBe(2);") },
			});
			const { status, envelope } = reprove(app, [
				CART_ID,
				`${OK_TEST}::B2: one is uno`,
			]);
			expect
				.soft(envelope.data?.outcome, JSON.stringify(envelope))
				.toBe("red (import)");
			expect
				.soft(envelope.data?.tests?.map(({ bucket }) => bucket))
				.toEqual(["failed-import", "not-found"]);
			expect.soft(envelope.verdict).toBe("changes-required");
			expect.soft(status).toBe(1);
		},
		ZOO_TIMEOUT,
	);
});

describe("odin#1: a whole-file run (no --test) with a load error that is not an import red is failed-to-load", () => {
	const BROKEN = "tests/broken.test.ts";
	const SYNTAX = `it(${JSON.stringify(CART_TITLE)}, () => {\n`;
	const SYNTAX_LOAD = (file) =>
		new RegExp(
			`^${file.replaceAll(".", "\\.")}: .* \\(not an import of something the slice adds\\)$`,
		);
	const SUMMARY = (outcome) =>
		new RegExp(`^reprove-red ${outcome} at [0-9a-f]{12}: no named test$`);

	/** `odin reprove-red` on the whole slice (no `--test`) with the real Vitest,
	    `flags` before `--link`: its exit code and envelope. */
	const reproveWhole = ({ repo, candidate }, flags = []) => {
		const res = odinIn(repo.dir, [
			"reprove-red",
			"--commit",
			candidate,
			...flags,
			"--link",
			"node_modules",
			"--",
			...VITEST,
		]);
		return { status: res.status, envelope: res.envelope() };
	};

	it(
		"a SyntaxError spec alone: failed-to-load, changes-required, exit 1, its load line kept",
		() => {
			const app = jsSlice({ slice: { [CART_TEST]: SYNTAX } });
			const { status, envelope } = reproveWhole(app);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect.soft(envelope.summary).toMatch(SUMMARY("failed-to-load"));
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([expect.stringMatching(SYNTAX_LOAD(CART_TEST))]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"a valid import red alone stays red (import), acceptable",
		() => {
			const { status, envelope } = reproveWhole(cartSlice());
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("acceptable");
			expect.soft(status).toBe(0);
			expect.soft(envelope.data?.outcome).toBe("red (import)");
		},
		ZOO_TIMEOUT,
	);

	it(
		"an import red file beside a SyntaxError file: failed-to-load, changes-required, both load lines kept",
		() => {
			const app = cartSlice({ slice: { [BROKEN]: SYNTAX } });
			const { status, envelope } = reproveWhole(app);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect
				.soft([...(envelope.data?.load_errors ?? [])].sort())
				.toEqual([
					expect.stringMatching(SYNTAX_LOAD(BROKEN)),
					expect.stringMatching(
						/^tests\/cart\.test\.ts: .* \(the slice adds src\/cart\.ts\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"a test importing the slice-added src/lib/foo.ts through a configured @/ alias: failed-to-load, changes-required, the unresolved-alias reason named",
		() => {
			const FOO_TEST = "tests/foo.test.ts";
			const app = jsSlice({
				base: { "vitest.config.ts": ALIAS_CONFIG },
				slice: {
					"src/lib/foo.ts": "export const foo = 1;\n",
					[FOO_TEST]: testFile(
						['import { foo } from "@/lib/foo";'],
						"H11: foo is one",
						"expect(foo).toBe(1);",
					),
				},
			});
			const { status, envelope } = reproveWhole(app);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect.soft(envelope.summary).toMatch(SUMMARY("failed-to-load"));
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					expect.stringMatching(
						/^tests\/foo\.test\.ts: .*\(unresolved specifier '@\/lib\/foo' \(alias or missing package; only relative or scratch-local paths prove import red\)\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"--repeat 2: failed-to-load in every run, changes-required, never flaky",
		() => {
			const app = jsSlice({ slice: { [CART_TEST]: SYNTAX } });
			const { status, envelope } = reproveWhole(app, ["--repeat", "2"]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect
				.soft(envelope.data?.repeats?.map(({ outcome }) => outcome))
				.toEqual(["failed-to-load", "failed-to-load"]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"--expect green: a pin whose spec fails to load is changes-required, pin failed to load at base",
		() => {
			const app = jsSlice({ slice: { [CART_TEST]: SYNTAX } });
			const { status, envelope } = reproveWhole(app, ["--expect", "green"]);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("failed-to-load");
			expect
				.soft(envelope.summary)
				.toMatch(
					/^reprove-pin changes-required at [0-9a-f]{12}: pin failed to load at base$/,
				);
		},
		ZOO_TIMEOUT,
	);
});

describe("W3a S1: JS support code runs at its base version; wiring and data are overlaid (B3)", () => {
	const STORE = "tests/fixtures/store.ts";

	it(
		"example 7: an added tests/fixtures/store.ts is not overlaid, so the test importing it is failed-to-load with a --support hint (#11)",
		() => {
			const app = jsSlice({
				slice: {
					[STORE]: 'export const value = "slice";\n',
					[CART_TEST]: testFile(
						['import { value } from "./fixtures/store";'],
						CART_TITLE,
						'expect(value).toBe("slice");',
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.diagnostics, JSON.stringify(envelope))
				.toContain(NOT_OVERLAID(STORE));
			expect.soft(envelope.data?.copied).toEqual([`test: ${CART_TEST}`]);
			expect.soft(envelope.data?.tests?.[0]?.bucket).toBe("failed-to-load");
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toMatch(
					/\(un-overlaid test-support file tests\/fixtures\/store\.ts: re-run with --support tests\/fixtures\/store\.ts\)$/,
				);
			expect.soft(envelope.verdict).toBe("changes-required");
		},
		ZOO_TIMEOUT,
	);

	it(
		"odin#6: an added tests/helpers.ts is failed-to-load without --support; with it the spec fails on the behavior",
		() => {
			const HELPER = "tests/helpers.ts";
			const app = jsSlice({
				base: { "src/cart.ts": "export const cart = 1;\n" },
				slice: {
					"src/cart.ts": "export const cart = 2;\n",
					[HELPER]: "export const expected = 2;\n",
					[CART_TEST]: testFile(
						[
							'import { cart } from "../src/cart";',
							'import { expected } from "./helpers";',
						],
						CART_TITLE,
						"expect(cart).toBe(expected);",
					),
				},
			});
			const without = reprove(app, [CART_ID]).envelope;
			expect
				.soft(without.diagnostics, JSON.stringify(without))
				.toContain(NOT_OVERLAID(HELPER));
			expect.soft(without.data?.tests?.[0]?.bucket).toBe("failed-to-load");
			expect.soft(without.verdict).toBe("changes-required");
			expect
				.soft(without.data?.load_errors?.[0])
				.toMatch(
					/\(un-overlaid test-support file tests\/helpers\.ts: re-run with --support tests\/helpers\.ts\)$/,
				);

			const { envelope } = reprove(app, [CART_ID], { support: [HELPER] });
			expect
				.soft(envelope.data?.tests?.[0]?.bucket, JSON.stringify(envelope))
				.toBe("failed");
			expect.soft(envelope.data?.outcome).toBe("red");
			expect.soft(envelope.data?.support_overlaid).toEqual([HELPER]);
			expect
				.soft(
					envelope.diagnostics.filter((line) => line.includes("not overlaid")),
				)
				.toEqual([]);
			expect.soft(envelope.verdict).toBe("acceptable");
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 8: a changed tests/fixtures/store.ts is not overlaid: the base version runs",
		() => {
			const app = jsSlice({
				base: { [STORE]: 'export const value = "base";\n' },
				slice: {
					[STORE]: 'export const value = "slice";\n',
					[CART_TEST]: testFile(
						['import { value } from "./fixtures/store";'],
						CART_TITLE,
						'expect(value).toBe("slice");',
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.diagnostics, JSON.stringify(envelope))
				.toContain(NOT_OVERLAID(STORE));
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: CART_ID,
					bucket: "failed",
					reason: expect.stringContaining("'base'"),
					green: "green",
					green_why: null,
				},
			]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 19: a deleted tests/fixtures/old.ts is not removed and is named",
		() => {
			const OLD = "tests/fixtures/old.ts";
			const app = jsSlice({
				base: { [OLD]: 'export const value = "base";\n' },
				slice: {
					[CART_TEST]: testFile(
						['import { value } from "./fixtures/old";'],
						CART_TITLE,
						'expect(value).toBe("gone");',
					),
				},
				drop: [OLD],
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.diagnostics, JSON.stringify(envelope))
				.toContain(NOT_OVERLAID(OLD));
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: CART_ID,
					bucket: "failed",
					reason: expect.stringContaining("'base'"),
					// The commit deletes the helper its test imports.
					green: "fails",
					green_why: expect.stringMatching(
						/^its file does not load on the commit \(/,
					),
				},
			]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 9: an added tests/fixtures/cart.json is test data: overlaid",
		() => {
			const app = jsSlice({
				slice: {
					"tests/fixtures/cart.json": '{ "items": 3 }\n',
					[CART_TEST]: testFile(
						['import cart from "./fixtures/cart.json";'],
						CART_TITLE,
						"expect(cart.items).toBe(0);",
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.copied, JSON.stringify(envelope))
				.toContain("fixture: tests/fixtures/cart.json");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: CART_ID,
					bucket: "failed",
					reason: expect.stringMatching(/expected 3 to be \+?0/),
					green: "fails",
					green_why: expect.stringMatching(
						/^it fails on the commit too \(expected 3 to be \+?0/,
					),
				},
			]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 20: a .py file under fixtures/ in a JS run is data: overlaid",
		() => {
			const app = jsSlice({
				slice: {
					"tests/fixtures/data.py": "VALUE = 3\n",
					[CART_TEST]: testFile(
						['import { readFileSync } from "node:fs";'],
						CART_TITLE,
						'expect(readFileSync(new URL("./fixtures/data.py", import.meta.url), "utf-8")).toBe("");',
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.copied, JSON.stringify(envelope))
				.toContain("fixture: tests/fixtures/data.py");
			expect.soft(envelope.data?.tests?.[0]?.reason).toContain("VALUE = 3");
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 10: a changed src/__mocks__/api.ts is wiring: overlaid",
		() => {
			const MOCK = "src/__mocks__/api.ts";
			const app = jsSlice({
				base: { [MOCK]: 'export const api = "base";\n' },
				slice: {
					[MOCK]: 'export const api = "slice";\n',
					[CART_TEST]: testFile(
						['import { api } from "../src/__mocks__/api";'],
						CART_TITLE,
						'expect(api).toBe("never");',
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.copied, JSON.stringify(envelope))
				.toContain(`fixture: ${MOCK}`);
			expect.soft(envelope.diagnostics).not.toContain(NOT_OVERLAID(MOCK));
			expect.soft(envelope.data?.tests?.[0]?.reason).toContain("'slice'");
		},
		ZOO_TIMEOUT,
	);

	it(
		"example 10: a __mocks__ file importing an added ../../src/new.ts is failed-import, resolved against the mock's location",
		() => {
			const app = jsSlice({
				slice: {
					"src/new.ts": "export const fresh = 1;\n",
					"tests/__mocks__/api.ts": 'export { fresh } from "../../src/new";\n',
					[CART_TEST]: testFile(
						['import { fresh } from "./__mocks__/api";'],
						CART_TITLE,
						"expect(fresh).toBe(1);",
					),
				},
			});
			const { envelope } = reprove(app, [CART_ID]);
			expect
				.soft(envelope.data?.copied, JSON.stringify(envelope))
				.toContain("fixture: tests/__mocks__/api.ts");
			expect.soft(envelope.data?.tests?.[0]?.bucket).toBe("failed-import");
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toMatch(/\(the slice adds src\/new\.ts\)$/);
			expect.soft(envelope.verdict).toBe("acceptable");
		},
		ZOO_TIMEOUT,
	);
});

// Example 11 with the real Playwright (its own load-error wording): a CommonJS project,
// as a TypeScript spec in a package without "type": "module" loads. Its wording, from
// Playwright 1.65.1's JSON report: `Error: Cannot find module './pages/cart.page'`, then
// `Require stack:` and `- <the spec's absolute path>` on the following lines.
describe("W3a S1: a real Playwright spec importing an added page object (example 11)", () => {
	const playwright = realPlaywright();
	const SPEC = "e2e/cart.spec.ts";
	const PAGE = "e2e/pages/cart.page.ts";
	const TITLE = "B1: the cart page counts";

	it.skipIf(playwright.unavailable)(
		`the page object is not overlaid and the spec is failed-to-load, changes-required with a --support hint (#11) ${playwright.unavailable ?? ""}`,
		() => {
			const repo = zooRepo();
			repo.put("package.json", '{ "name": "app", "private": true }\n');
			repo.put(
				"playwright.config.ts",
				'export default { testDir: "./e2e" };\n',
			);
			linkPlaywright(repo);
			const base = repo.commit("base");
			repo.put(PAGE, "export class CartPage {\n\tcount = 1;\n}\n");
			repo.put(
				SPEC,
				[
					'import { expect, test } from "@playwright/test";',
					'import { CartPage } from "./pages/cart.page";',
					`test(${JSON.stringify(TITLE)}, async () => {`,
					"\texpect(new CartPage().count).toBe(1);",
					"});",
					"",
				].join("\n"),
			);
			const candidate = repo.commit("slice");
			const { runs } = preflightThenReprove(repo, {
				base,
				candidate,
				behaviors: [
					{ id: "B1", does: "the cart page", test: TITLE, file: SPEC },
				],
			});
			const { line, envelope } = runFor(runs, SPEC);
			expect
				.soft(line)
				.toMatch(
					/--env PLAYWRIGHT_JSON_OUTPUT_FILE=\{report\} -- node node_modules\/@playwright\/test\/cli\.js test /,
				);
			expect
				.soft(envelope.diagnostics, JSON.stringify(envelope))
				.toContain(NOT_OVERLAID(PAGE));
			expect.soft(envelope.data?.outcome).toBe("red");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: `${SPEC}::${TITLE}`,
					bucket: "failed-to-load",
					reason: "Error: Cannot find module './pages/cart.page'",
					green: null,
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					"e2e/cart.spec.ts: Error: Cannot find module './pages/cart.page' (un-overlaid test-support file e2e/pages/cart.page.ts: re-run with --support e2e/pages/cart.page.ts)",
				]);
			expect.soft(envelope.verdict).toBe("changes-required");
		},
		ZOO_TIMEOUT,
	);
});

// W3a S1b: the same with the real Playwright in an ESM project ("type": "module"). Its
// wording, from Playwright 1.65.1's JSON report: `Error: Cannot find module '<the missing
// module's absolute path in the scratch copy>' imported from <the importer's absolute
// path>`, the error's location.file `<anonymous>`. The load error stands in its importer
// when that is inside the scratch copy and not under node_modules/ (playwright-report.mjs).
describe("W3a S1b: a real Playwright ESM project's load errors stand in their importer", () => {
	const playwright = realPlaywright();
	const SPEC = "e2e/cart.spec.ts";
	const TITLE = "B1: the cart page counts";
	const ID = `${SPEC}::${TITLE}`;
	const HELPER = "e2e/helpers/shared.mjs";

	/** An ESM app with the real Playwright linked in: a base commit holding `base`, then a
	    slice commit writing `slice` and SPEC as `spec`. */
	const esmSlice = ({ base = {}, slice = {}, spec }) => {
		const repo = zooRepo();
		repo.put(
			"package.json",
			'{ "name": "app", "private": true, "type": "module" }\n',
		);
		repo.put("playwright.config.ts", 'export default { testDir: "./e2e" };\n');
		linkPlaywright(repo);
		for (const [path, text] of Object.entries(base)) repo.put(path, text);
		const baseSha = repo.commit("base");
		for (const [path, text] of Object.entries(slice)) repo.put(path, text);
		repo.put(SPEC, spec);
		return { repo, base: baseSha, candidate: repo.commit("slice") };
	};

	const specImporting = (line, body) =>
		[
			'import { expect, test } from "@playwright/test";',
			line,
			`test(${JSON.stringify(TITLE)}, async () => {`,
			`\t${body}`,
			"});",
			"",
		].join("\n");

	/** The SPEC run of odin preflight then reprove-red on the slice. */
	const reproved = (app) => {
		const { runs } = preflightThenReprove(app.repo, {
			...app,
			behaviors: [{ id: "B1", does: "the cart page", test: TITLE, file: SPEC }],
		});
		return runFor(runs, SPEC);
	};

	const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

	/** A pattern of an absolute path ending in the folders and file `parts`, its
	    separators the system's own (`\` on Windows, `/` elsewhere). */
	const absolute = (...parts) =>
		String.raw`(?:[A-Za-z]:\\|/)[^']*?` +
		parts.map((part) => String.raw`[\\/]${escaped(part)}`).join("");

	/** Node's ESM missing-module message as Playwright 1.65.1 reports it, as a pattern. */
	const esmMissing = (missing, importer) =>
		`Error: Cannot find module '${absolute(...missing)}' imported from ${absolute(...importer)}`;

	const line = (...pieces) => new RegExp(`^${pieces.join("")}$`);

	it.skipIf(playwright.unavailable)(
		`a spec importing an added page object: failed-to-load, changes-required with a --support hint, the scratch-absolute form read (#11) ${playwright.unavailable ?? ""}`,
		() => {
			const app = esmSlice({
				slice: {
					"e2e/pages/cart.page.ts":
						"export class CartPage {\n\tcount = 1;\n}\n",
				},
				spec: specImporting(
					'import { CartPage } from "./pages/cart.page";',
					"expect(new CartPage().count).toBe(1);",
				),
			});
			const { status, envelope } = reproved(app);
			const missing = esmMissing(
				["e2e", "pages", "cart.page"],
				["e2e", "cart.spec.ts"],
			);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("red");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: ID,
					bucket: "failed-to-load",
					reason: expect.stringMatching(line(missing)),
					green: null,
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					expect.stringMatching(
						line(
							escaped("e2e/cart.spec.ts: "),
							missing,
							escaped(
								" (un-overlaid test-support file e2e/pages/cart.page.ts: re-run with --support e2e/pages/cart.page.ts)",
							),
						),
					),
				]);
		},
		ZOO_TIMEOUT,
	);

	// Playwright 1.65.1 gives a native-ESM missing export no location at all, its message
	// `SyntaxError: The requested module './pages/cart.page.mjs' does not provide an
	// export named 'CartPage'` (the specifier as written): it stands in the one target
	// spec importing CartPage from that module.
	it.skipIf(playwright.unavailable)(
		`a spec importing a named export the slice adds to a local page-object .mjs: failed-to-load, changes-required with a --support hint (#11) ${playwright.unavailable ?? ""}`,
		() => {
			const app = esmSlice({
				base: { "e2e/pages/cart.page.mjs": "export class Other {}\n" },
				slice: {
					"e2e/pages/cart.page.mjs":
						"export class Other {}\nexport class CartPage {\n\tcount = 1;\n}\n",
				},
				spec: specImporting(
					'import { CartPage } from "./pages/cart.page.mjs";',
					"expect(new CartPage().count).toBe(1);",
				),
			});
			const { status, envelope } = reproved(app);
			const missing =
				"SyntaxError: The requested module './pages/cart.page.mjs' does not provide an export named 'CartPage'";
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect.soft(envelope.data?.outcome).toBe("red");
			expect.soft(envelope.data?.tests).toEqual([
				{
					id: ID,
					bucket: "failed-to-load",
					reason: missing,
					green: null,
					green_why: null,
				},
			]);
			expect
				.soft(envelope.data?.load_errors?.[0])
				.toBe(
					`e2e/cart.spec.ts: ${missing} (un-overlaid test-support file e2e/pages/cart.page.mjs: re-run with --support e2e/pages/cart.page.mjs)`,
				);
		},
		ZOO_TIMEOUT,
	);

	it.skipIf(playwright.unavailable)(
		`a non-target helper importing a missing module: the helper's load, stopped outside the targets, broken ${playwright.unavailable ?? ""}`,
		() => {
			const app = esmSlice({
				base: {
					[HELPER]:
						'import { gone } from "./gone.mjs";\nexport const shared = gone;\n',
				},
				// The slice adds the module the helper imports; support code, it is not
				// overlaid, so the helper still fails at the base, and never as the spec's red.
				slice: { "e2e/helpers/gone.mjs": "export const gone = 1;\n" },
				spec: specImporting(
					'import { shared } from "./helpers/shared.mjs";',
					"expect(shared).toBe(1);",
				),
			});
			const { status, envelope } = reproved(app);
			expect.soft(envelope.verdict, JSON.stringify(envelope)).toBe("broken");
			expect.soft(status).toBe(2);
			expect
				.soft(envelope.diagnostics)
				.toContainEqual(
					expect.stringMatching(
						line(
							escaped(
								"result: broken: playwright stopped before any test: e2e/helpers/shared.mjs: ",
							),
							esmMissing(
								["e2e", "helpers", "gone.mjs"],
								["e2e", "helpers", "shared.mjs"],
							),
						),
					),
				);
		},
		ZOO_TIMEOUT,
	);

	it.skipIf(playwright.unavailable)(
		`a package in the linked node_modules/ (outside the scratch copy) importing a missing module: never re-attributed, broken ${playwright.unavailable ?? ""}`,
		() => {
			const app = esmSlice({
				spec: specImporting(
					'import { y } from "fakepkg";',
					"expect(y).toBe(1);",
				),
			});
			app.repo.put(
				"node_modules/fakepkg/package.json",
				'{ "name": "fakepkg", "type": "module", "main": "index.js" }\n',
			);
			app.repo.put(
				"node_modules/fakepkg/index.js",
				'import { x } from "./missing.js";\nexport const y = x;\n',
			);
			const { status, envelope } = reproved(app);
			expect.soft(envelope.verdict, JSON.stringify(envelope)).toBe("broken");
			expect.soft(status).toBe(2);
			expect
				.soft(envelope.diagnostics)
				.toContainEqual(
					expect.stringMatching(
						line(
							escaped(
								"result: broken: playwright stopped before any test: e2e/<anonymous>: ",
							),
							esmMissing(
								["node_modules", "fakepkg", "missing.js"],
								["node_modules", "fakepkg", "index.js"],
							),
						),
					),
				);
		},
		ZOO_TIMEOUT,
	);

	it.skipIf(playwright.unavailable)(
		`a spec with a syntax error names its own file and no importer: failed-to-load, never failed-import ${playwright.unavailable ?? ""}`,
		() => {
			const app = esmSlice({
				spec: `import { expect, test } from "@playwright/test";\ntest(${JSON.stringify(TITLE)}, async () => {\n`,
			});
			const { status, envelope } = reproved(app);
			expect
				.soft(envelope.verdict, JSON.stringify(envelope))
				.toBe("changes-required");
			expect.soft(status).toBe(1);
			expect
				.soft(envelope.data?.tests?.map(({ bucket }) => bucket))
				.toEqual(["failed-to-load"]);
			expect
				.soft(envelope.data?.load_errors)
				.toEqual([
					expect.stringMatching(
						/^e2e\/cart\.spec\.ts: SyntaxError: .*cart\.spec\.ts: Unexpected token \(3:0\) \(not an import of something the slice adds\)$/,
					),
				]);
		},
		ZOO_TIMEOUT,
	);
});
