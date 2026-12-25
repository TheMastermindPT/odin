// tests/reprove-red-src-support.test.mjs: `--support` of a test helper kept inside a `src`
// folder. Overlaying production code would run the slice's own code in the run at the
// base, so such a path is taken only when it is surely test support: its name says so, it
// is there at the base, and nothing but tests and other such helpers uses it, at the base
// and on the commit. Otherwise a `Test support:` line of the slice's contract settles it,
// but never for a file that production code imports. The recorder stands in for the
// runner, except in the report's own case, which runs the real Vitest.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	drop,
	NODE,
	newRepo,
	put,
	RECORDER,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	odinIn,
	ZOO_TIMEOUT,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";
import { runOdin } from "./helpers/odin.ts";

afterEach(cleanup);
afterEach(cleanupZoo);

const FAKE = "src/cart-fake.ts";
const TEST = "tests/cart.test.ts";
const OLD_FAKE = "export const fake = 1;\n";
const NEW_FAKE = "export const fake = 1;\nexport const full = 2;\n";
const USES_FAKE = 'import { full } from "../src/cart-fake";\n';

/** A repository with `base` committed, then `slice` (null deletes a path). */
const repoOf = (base, slice) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	for (const [path, text] of Object.entries(base)) put(repo, path, text);
	commitAll(repo, "base");
	for (const [path, text] of Object.entries(slice))
		text === null ? drop(repo, path) : put(repo, path, text);
	return { repo, commit: commitAll(repo, "slice") };
};

/** The words that overlay `path` in a re-proof of `commit`. */
const words = ({ repo, commit }, path) => [
	"--commit",
	commit,
	"--support",
	path,
	"--",
	NODE,
	join(repo, "rec.mjs"),
	"--out",
	join(tempDir(), "out.json"),
	"{tests}",
	"--code",
	"1",
];

const overlay = (s, path) => runHelper(words(s, path), s.repo);

/** The slice of the report, with more files at the base (`base`) or in the slice. */
const cartSlice = ({ base = {}, slice = {} } = {}) =>
	repoOf(
		{ "src/cart.ts": "export const cart = 1;\n", [FAKE]: OLD_FAKE, ...base },
		{ [FAKE]: NEW_FAKE, [TEST]: USES_FAKE, ...slice },
	);

const PY_HELPER = "src/shop/testing/carts.py";
const PY_TEST = "tests/test_cart.py";
const PY_IMPORT = "from shop.testing.carts import full\n";
const pySlice = ({ base = {}, slice = {}, path = PY_HELPER } = {}) =>
	repoOf(
		{ [path]: "FAKE = 1\n", ...base },
		{ [path]: "FAKE = 1\nfull = 2\n", [PY_TEST]: PY_IMPORT, ...slice },
	);

describe("a helper in src that is surely test support is overlaid", () => {
	it.each([
		["only the slice's test imports it", {}],
		[
			"tests import it through an alias, at the base too",
			{ base: { "src/old.test.ts": 'import "@/cart-fake";\n' } },
		],
		[
			"another such helper imports it, and only tests import that one",
			{
				base: {
					"src/testing/carts.ts": 'export * from "../cart-fake";\n',
					"tests/old.test.ts": 'import "../src/testing/carts";\n',
				},
			},
		],
		[
			"a helper outside src and the runner's setup file import it",
			{
				base: {
					"tests/helpers.ts": USES_FAKE,
					"vitest.setup.ts": 'import "./src/cart-fake";\n',
				},
			},
		],
		[
			"production code imports another file of the same name, or only files of another folder by a pattern",
			{
				base: {
					"lib/cart-fake.ts": "",
					"lib/main.ts":
						'import "./cart-fake";\nexport const at = (n) => import(`./pages/${n}.ts`);\n',
					"notes.md": "See `src/cart-fake`.\n",
				},
			},
		],
	])(
		"%s",
		(_name, files) => {
			const run = overlay(cartSlice(files), FAKE);
			expect(run.stderr).toBe("");
			expect(run.lines).toContain(`support: ${FAKE}`);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Python helper that only tests import",
		() => {
			const run = overlay(pySlice(), PY_HELPER);
			expect(run.stderr).toBe("");
			expect(run.lines).toContain(`support: ${PY_HELPER}`);
		},
		TEST_TIMEOUT,
	);
});

const refused = (run, why) => {
	expect.soft(run.status).toBe(2);
	expect.soft(run.stdout).toBe("");
	expect(run.stderr).toBe(`reprove-red: broken: ${why}\n`);
};
const inUse = (path, file, where) =>
	`--support ${path}: production code at ${where} uses it (${file}), so it is never overlaid`;
const unsure = (path, found) =>
	`--support ${path}: cannot tell that this file in src is only test support (${found}); if it is, name it under its behavior in the slice's contract: "  - Test support: \`${path}\`"`;

describe("production code in src is never overlaid", () => {
	it.each([
		["an import", "src/main.ts", 'import { fake } from "./cart-fake";\n'],
		["an import with .js", "src/main.ts", 'import "./cart-fake.js";\n'],
		["a re-export", "src/index.ts", 'export * from "./cart-fake";\n'],
		["a lazy import", "src/main.ts", 'void import("./cart-fake");\n'],
		["a require", "src/main.cjs", 'require("./cart-fake.ts");\n'],
		[
			"an import in a component",
			"src/App.vue",
			'<script>\nimport { fake } from "./cart-fake";\n</script>\n',
		],
		["a script", "scripts/seed.ts", 'import "../src/cart-fake";\n'],
	])(
		"%s from production code at the base refuses it, also when the slice removes it",
		(_name, file, text) => {
			const s = cartSlice({ base: { [file]: text }, slice: { [file]: null } });
			refused(overlay(s, FAKE), inUse(FAKE, file, "the base"));
		},
		TEST_TIMEOUT,
	);

	it(
		"so does one the slice adds",
		() => {
			const s = cartSlice({
				slice: { "src/main.ts": 'import "./cart-fake";\n' },
			});
			refused(overlay(s, FAKE), inUse(FAKE, "src/main.ts", "the commit"));
		},
		TEST_TIMEOUT,
	);

	it(
		"so does one through another helper",
		() => {
			const s = cartSlice({
				base: {
					"src/testing/carts.ts": 'export * from "../cart-fake";\n',
					"src/main.ts": 'import "./testing/carts";\n',
				},
			});
			refused(overlay(s, FAKE), inUse(FAKE, "src/main.ts", "the base"));
		},
		TEST_TIMEOUT,
	);

	it.each([
		["from shop.testing.carts import FAKE\n"],
		["import shop.testing.carts as carts\n"],
		["from shop.testing import (\n    other,\n    carts,\n)\n"],
		["from .testing.carts import FAKE\n"],
		["from .testing import carts\n"],
	])(
		"a Python helper that production code imports: %j",
		(text) => {
			const s = pySlice({ base: { "src/shop/main.py": text } });
			refused(
				overlay(s, PY_HELPER),
				inUse(PY_HELPER, "src/shop/main.py", "the base"),
			);
		},
		TEST_TIMEOUT,
	);
});

describe("a file in src nobody can tell is refused, the answer naming the contract line", () => {
	it.each([
		[
			"production code that only tests import yet",
			{ slice: { "src/cart.ts": "export const cart = 2;\n" } },
			"src/cart.ts",
			"its name does not say so",
		],
		[
			"a helper the slice adds",
			{ slice: { "src/new-fake.ts": "", [TEST]: 'import "../src/new-fake";' } },
			"src/new-fake.ts",
			"the slice adds it, so the base does not show who uses it",
		],
		[
			"a helper no test imports",
			{ slice: { [TEST]: "" } },
			FAKE,
			"no test on the commit imports it",
		],
		[
			"an alias import in production code",
			{ base: { "src/main.ts": 'import "@/cart-fake";\n' } },
			FAKE,
			"src/main.ts at the base may use it",
		],
		[
			"a package entry",
			{
				base: {
					"package.json": '{ "exports": { "./fake": "./src/cart-fake.ts" } }',
				},
			},
			FAKE,
			"package.json at the base may use it",
		],
		[
			"production code that loads files by a pattern",
			{ base: { "src/main.ts": 'import.meta.glob("./*.ts");\n' } },
			FAKE,
			"src/main.ts at the base may use it",
		],
		[
			"production code that imports a name it works out",
			{ base: { "lib/main.ts": "export const at = (n) => import(n);\n" } },
			FAKE,
			"lib/main.ts at the base may use it",
		],
		[
			"a story",
			{ base: { "src/cart.stories.tsx": 'import "./cart-fake";\n' } },
			FAKE,
			"src/cart.stories.tsx at the base may use it",
		],
	])(
		"%s",
		(_name, files, path, found) => {
			refused(overlay(cartSlice(files), path), unsure(path, found));
		},
		TEST_TIMEOUT,
	);

	it.each([
		["a plugin named in a string", 'PLUGINS = ["shop.testing.carts"]\n'],
		[
			"a module name worked out",
			"import importlib\nimportlib.import_module(name)\n",
		],
	])(
		"Python: %s",
		(_name, text) => {
			const s = pySlice({ base: { "src/shop/main.py": text } });
			refused(
				overlay(s, PY_HELPER),
				unsure(PY_HELPER, "src/shop/main.py at the base may use it"),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"an index file or a package's __init__.py is imported by its folder's name",
		() => {
			const index = "src/testing/index.ts";
			const js = cartSlice({ base: { [index]: "" }, slice: { [index]: "1;" } });
			const found = "it is imported by the name of its folder";
			refused(overlay(js, index), unsure(index, found));
			const init = "src/shop/testing/__init__.py";
			refused(overlay(pySlice({ path: init }), init), unsure(init, found));
		},
		TEST_TIMEOUT,
	);
});

describe("a `Test support:` line of the slice's contract settles it", () => {
	const SLICE = ".odin/artifacts/slices/feat/01-s1.md";
	const contract = (line) =>
		`---\nbranch: main\n---\n### Test Contract: s1\n\n- **Behavior B1**: It counts.\n  - Example: 1 -> 1.\n${line}`;
	/** `odin reprove-red` overlaying `path`, the slice's contract holding `line`. */
	const withLine = (files, path, line) => {
		const s = cartSlice(files);
		put(s.repo, SLICE, contract(line));
		const args = ["--slice-file", SLICE, ...words(s, path)];
		return runOdin(["reprove-red", ...args], s.repo).json();
	};
	const CART = { slice: { "src/cart.ts": "export const cart = 2;\n" } };

	it(
		"a named file that no production code imports is overlaid",
		() => {
			const line = "  - Test support: `src/other.ts`, `src/cart.ts`\n";
			const named = withLine(CART, "src/cart.ts", line);
			expect(named.data?.support_overlaid, JSON.stringify(named)).toEqual([
				"src/cart.ts",
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["the contract names another file", "  - Test support: `src/other.ts`\n"],
		[
			"the line is prose beside the behavior",
			"\nTest support: `src/cart.ts`\n",
		],
	])(
		"%s: still refused",
		(_name, line) => {
			const { verdict, summary } = withLine(CART, "src/cart.ts", line);
			expect(verdict).toBe("broken");
			expect(summary).toBe(unsure("src/cart.ts", "its name does not say so"));
		},
		TEST_TIMEOUT,
	);

	it(
		"a file that production code imports is refused, whatever the contract says",
		() => {
			const { verdict, summary } = withLine(
				{ base: { "src/main.ts": 'import "./cart-fake";\n' } },
				FAKE,
				`  - Test support: \`${FAKE}\`\n`,
			);
			expect(verdict).toBe("broken");
			expect(summary).toBe(inUse(FAKE, "src/main.ts", "the base"));
		},
		TEST_TIMEOUT,
	);
});

describe("the report's case, with the real Vitest", () => {
	it(
		"a refactor pin whose test needs a new export of a fake beside the source runs at the base",
		() => {
			const repo = zooRepo();
			repo.put("package.json", '{ "name": "app", "type": "module" }\n');
			linkVitest(repo);
			repo.put("src/cart.ts", "export const count = (c) => c.length;\n");
			repo.put(FAKE, "export const one = [1];\n");
			repo.commit("base");
			repo.put("src/cart.ts", "export const count = ({ length }) => length;\n");
			repo.put(FAKE, "export const one = [1];\nexport const two = [1, 2];\n");
			repo.put(
				"src/cart.test.ts",
				'import { expect, it } from "vitest";\nimport { count } from "./cart";\nimport { two } from "./cart-fake";\nit("B1: counts", () => { expect(count(two)).toBe(2); });\n',
			);
			const commit = repo.commit("slice");
			const envelope = odinIn(repo.dir, [
				"reprove-red",
				"--expect",
				"green",
				"--commit",
				commit,
				"--test",
				"src/cart.test.ts::B1: counts",
				"--support",
				FAKE,
				"--link",
				"node_modules",
				"--",
				"node",
				"node_modules/vitest/vitest.mjs",
				"run",
				"--reporter=junit",
				"--outputFile={report}",
				"{tests}",
			]).envelope();
			expect(envelope.verdict, JSON.stringify(envelope)).toBe("acceptable");
			expect(envelope.data.support_overlaid).toEqual([FAKE]);
		},
		ZOO_TIMEOUT,
	);
});
