// tests/js-import-red.test.mjs — the JS/TS import-red rule (W3a S1), message parsing
// only: whether a Vitest or Playwright file-level load failure is the slice's expected
// red. It is red only when the missing module resolves to a file the slice adds (at the
// slice commit, not at the base), or when a native ESM missing-export error names a name
// the slice adds to that file. Every other load failure stays not red, its reason named.
// The real runners' wording is pinned in tests/fixture-zoo-js-import-red.test.mjs; these
// cases feed the module the message forms directly, with made-up trees.

import { describe, expect, it } from "vitest";
import {
	jsLoadRecords,
	judgeJsLoads,
} from "../skills/_shared/js-import-red.mjs";

const SCRATCH = "C:\\Temp\\odin-rr-abc";
const SLASHED = "C:/Temp/odin-rr-abc";

/** Trees whose base holds `base` files and whose commit holds them plus `added`
    (`{ path: text }` at each revision; `changed` overrides the commit's text). */
const treesOf = ({ base = {}, added = {}, changed = {} } = {}) => {
	const at = { base: { ...base }, commit: { ...base, ...added, ...changed } };
	return {
		base: "base",
		commit: "commit",
		baseFiles: Object.keys(at.base),
		commitFiles: Object.keys(at.commit),
		textAt: (rev, path) => at[rev][path],
	};
};

/** A file-level load record of `file` (from the run folder) failing with `failure`. */
const load = (file, failure, detail) => ({
	classname: file,
	name: file,
	failed: true,
	failure,
	skipped: false,
	...(detail === undefined ? {} : { detail }),
});

/** The judgement of one load record. */
const judgeOne = (record, trees, { runPrefix = "", scratch = SCRATCH } = {}) =>
	judgeJsLoads([record], { trees, scratch, runPrefix });

const CART_ADDED = treesOf({
	added: { "src/cart.ts": "export const cart = 1;\n" },
});
const nodeMissing = (spec, from = `${SLASHED}/tests/cart.test.ts`) =>
	`Cannot find module '${spec}' imported from ${from}`;

describe("jsLoadRecords", () => {
	it("keeps only file-level load records (named after a selected file, failing)", () => {
		const records = [
			load("tests/a.test.ts", "boom"),
			{
				classname: "tests/a.test.ts",
				name: "a > b",
				failed: true,
				failure: "x",
				skipped: false,
			},
			{
				classname: "tests/b.test.ts",
				name: "tests/b.test.ts",
				failed: false,
				skipped: false,
			},
		];
		expect(
			jsLoadRecords(records, new Set(["tests/a.test.ts", "tests/b.test.ts"])),
		).toEqual([records[0]]);
	});

	it("a failure named after its own title, no selected path, is no load record (mocha-junit-reporter)", () => {
		const record = {
			classname: "adds",
			name: "adds",
			failed: true,
			failure: "expected 5, got 0",
			skipped: false,
		};
		expect(jsLoadRecords([record], new Set(["tests/a.test.ts"]))).toEqual([]);
	});

	it("a record a reader marks as a load counts whatever the selection (Jest, Playwright)", () => {
		const record = { ...load("tests/other.test.ts", "boom"), load: true };
		expect(jsLoadRecords([record], new Set())).toEqual([record]);
	});
});

describe("JS import red: a missing module the slice adds (B1)", () => {
	it("Node's form, scratch-absolute importer: red, the added file named", () => {
		const failure = nodeMissing("../src/cart");
		const judged = judgeOne(load("tests/cart.test.ts", failure), CART_ADDED);
		expect(judged).toEqual({
			red: true,
			redFiles: new Set(["tests/cart.test.ts"]),
			lines: [
				`load-error: tests/cart.test.ts: ${failure} (the slice adds src/cart.ts)`,
			],
		});
	});

	it("example 2: a candidate that exists at the base is not red: exists at the base", () => {
		const trees = treesOf({
			base: { "src/cart.cts": "" },
			added: { "src/cart.ts": "" },
		});
		const judged = judgeOne(
			load("tests/cart.test.ts", nodeMissing("../src/cart")),
			trees,
		);
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toMatch(/\(exists at the base: src\/cart\.cts\)$/);
	});

	it("a module the slice does not add is not red, its resolved path named", () => {
		const judged = judgeOne(
			load("tests/cart.test.ts", nodeMissing("../src/other")),
			CART_ADDED,
		);
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toMatch(
			/\(not a file the slice adds: src\/other\)$/,
		);
	});

	it("Vite's 'Failed to load url' form, resolved against its 'in' file", () => {
		const failure = `Error: Failed to load url ../src/cart (resolved id: ../src/cart) in ${SLASHED}/tests/cart.test.ts. Does the file exist?`;
		expect(judgeOne(load("tests/cart.test.ts", failure), CART_ADDED).red).toBe(
			true,
		);
	});

	it("Vite's 'Failed to resolve import' form with a relative spec, its from file read from the run folder", () => {
		const failure = `Error: Failed to resolve import "../src/cart" from "tests/cart.test.ts". Does the file exist?`;
		expect(judgeOne(load("tests/cart.test.ts", failure), CART_ADDED).red).toBe(
			true,
		);
		const web = treesOf({ added: { "web/src/cart.ts": "" } });
		expect(
			judgeOne(load("tests/cart.test.ts", failure), web, { runPrefix: "web" })
				.red,
		).toBe(true);
	});

	it("example 12: a directory import of an added index file is red", () => {
		const trees = treesOf({ added: { "src/cart/index.ts": "" } });
		const judged = judgeOne(
			load("tests/cart.test.ts", nodeMissing("../src/cart")),
			trees,
		);
		expect(judged.lines[0]).toMatch(/\(the slice adds src\/cart\/index\.ts\)$/);
	});

	it("example 10: resolved against the importer the message names (a __mocks__ file), not the spec file", () => {
		const trees = treesOf({ added: { "src/new.ts": "" } });
		const failure = nodeMissing(
			"../../src/new",
			`${SLASHED}/tests/__mocks__/api.ts`,
		);
		const judged = judgeOne(load("tests/cart.test.ts", failure), trees);
		expect(judged.lines[0]).toMatch(/\(the slice adds src\/new\.ts\)$/);
	});

	it("example 16: a .js specifier finds an added .ts; .mjs finds .mts; .cjs finds .cts; .jsx finds .tsx", () => {
		const cases = [
			["../src/cart.js", "src/cart.ts"],
			["../src/cart.js", "src/cart.tsx"],
			["../src/cart.mjs", "src/cart.mts"],
			["../src/cart.cjs", "src/cart.cts"],
			["../src/cart.jsx", "src/cart.tsx"],
		];
		for (const [spec, file] of cases) {
			const judged = judgeOne(
				load("tests/cart.test.ts", nodeMissing(spec)),
				treesOf({ added: { [file]: "" } }),
			);
			expect.soft(judged.lines[0], spec).toMatch(`(the slice adds ${file})`);
		}
	});

	it("example 16: a .json or .css specifier never swaps to a code file", () => {
		for (const spec of ["../src/cart.json", "../src/cart.css"]) {
			const judged = judgeOne(
				load("tests/cart.test.ts", nodeMissing(spec)),
				CART_ADDED,
			);
			expect.soft(judged.red, spec).toBe(false);
		}
		const json = treesOf({ added: { "src/cart.json": "{}" } });
		expect(
			judgeOne(
				load("tests/cart.test.ts", nodeMissing("../src/cart.json")),
				json,
			).red,
		).toBe(true);
	});

	it("a dotted name with no code extension (a page object) gets the code extensions", () => {
		const trees = treesOf({ added: { "e2e/pages/cart.page.ts": "" } });
		const judged = judgeOne(
			load("e2e/cart.spec.ts", "Error: Cannot find module './pages/cart.page'"),
			trees,
		);
		expect(judged.lines[0]).toMatch(
			/\(the slice adds e2e\/pages\/cart\.page\.ts\)$/,
		);
	});

	it("example 17: a ?query and a #hash are stripped; a CRLF message and a Windows C:/ path are read", () => {
		const query = nodeMissing("../src/cart?v=1");
		expect(judgeOne(load("tests/cart.test.ts", query), CART_ADDED).red).toBe(
			true,
		);
		const hash = nodeMissing("../src/cart#x");
		expect(judgeOne(load("tests/cart.test.ts", hash), CART_ADDED).red).toBe(
			true,
		);
		const crlf = `${nodeMissing("../src/cart", "c:\\Temp\\odin-rr-abc\\tests\\cart.test.ts")}\r`;
		expect(judgeOne(load("tests/cart.test.ts", crlf), CART_ADDED).red).toBe(
			true,
		);
	});

	it("example 6: an alias Vite resolved to a scratch-absolute path of an added file is red", () => {
		const failure = nodeMissing(`${SLASHED}/src/cart`);
		expect(judgeOne(load("tests/cart.test.ts", failure), CART_ADDED).red).toBe(
			true,
		);
		const backslashed = nodeMissing(`${SCRATCH}\\src\\cart`);
		expect(
			judgeOne(load("tests/cart.test.ts", backslashed), CART_ADDED).red,
		).toBe(true);
	});

	it("W3a S1b: a file:// URL's percent-encoded space matches a scratch path holding a space", () => {
		const scratch = "C:\\Temp\\odin rr";
		const failure = nodeMissing(
			"file:///C:/Temp/odin%20rr/src/cart.ts",
			"file:///C:/Temp/odin%20rr/tests/cart.test.ts",
		);
		const judged = judgeOne(load("tests/cart.test.ts", failure), CART_ADDED, {
			scratch,
		});
		expect(judged.lines).toEqual([
			`load-error: tests/cart.test.ts: ${failure} (the slice adds src/cart.ts)`,
		]);
	});

	it("Playwright's CommonJS form: no 'imported from', the importer read from its require stack", () => {
		const trees = treesOf({ added: { "src/new.ts": "" } });
		const failure = "Error: Cannot find module '../../src/new'";
		const detail = `${failure}\nRequire stack:\n- ${SCRATCH}\\e2e\\pages\\cart.page.ts\n- ${SCRATCH}\\e2e\\cart.spec.ts`;
		const judged = judgeOne(load("e2e/cart.spec.ts", failure, detail), trees);
		expect(judged.lines[0]).toMatch(/\(the slice adds src\/new\.ts\)$/);
	});

	it("with no importer named, the spec file is read from the run folder: --in web", () => {
		const trees = treesOf({ added: { "web/src/a.ts": "" } });
		const judged = judgeOne(
			load("tests/a.test.ts", "Error: Cannot find module '../src/a'"),
			trees,
			{ runPrefix: "web" },
		);
		expect(judged.lines).toEqual([
			"load-error: web/tests/a.test.ts: Error: Cannot find module '../src/a' (the slice adds web/src/a.ts)",
		]);
	});
});

describe("JS import red: everything else stays not red, its reason named (B2)", () => {
	const why = (failure, trees = CART_ADDED) =>
		judgeOne(load("tests/cart.test.ts", failure), trees);

	it("example 3: a missing package, in Node's and in Vite's form", () => {
		for (const failure of [
			`Cannot find package 'zod' imported from ${SLASHED}/tests/cart.test.ts`,
			`Error: Failed to resolve import "zod" from "tests/cart.test.ts". Does the file exist?`,
			"Error: Cannot find module 'zod'",
			`Cannot find package '@scope/pkg' imported from ${SLASHED}/tests/cart.test.ts`,
		]) {
			const judged = why(failure);
			expect.soft(judged.red, failure).toBe(false);
			expect
				.soft(judged.lines[0], failure)
				.toMatch(/\(missing package '[^']+'\)$/);
		}
	});

	it("example 6: a raw alias is not red, with the alias diagnostic", () => {
		const judged = why(
			`Cannot find package '@/cart' imported from ${SLASHED}/tests/cart.test.ts`,
		);
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toContain(
			"(unresolved specifier '@/cart' (alias or missing package; only relative or scratch-local paths prove import red))",
		);
		expect(
			why(`Error: Failed to resolve import "~/cart" from "tests/cart.test.ts".`)
				.lines[0],
		).toContain("unresolved specifier '~/cart'");
	});

	it("an absolute path outside the scratch copy fails closed", () => {
		const outside = why(nodeMissing("/abs/nowhere/q"));
		expect(outside.red).toBe(false);
		expect(outside.lines[0]).toMatch(
			/\(absolute path outside the scratch copy: \/abs\/nowhere\/q\)$/,
		);
		const importer = why(
			nodeMissing("../src/cart", "D:/elsewhere/tests/cart.test.ts"),
		);
		expect(importer.red).toBe(false);
		expect(importer.lines[0]).toMatch(
			/\(absolute path outside the scratch copy: D:\/elsewhere\/tests\/cart\.test\.ts\)$/,
		);
	});

	it("W3a S1b: a scratch-absolute path whose ../ climbs out of the copy fails closed", () => {
		const climbing = `${SLASHED}/tests/../../outside/cart`;
		const target = why(nodeMissing(climbing));
		expect.soft(target.red).toBe(false);
		expect
			.soft(target.lines[0])
			.toMatch(`(path escapes the repository: ${climbing})`);
		const importer = `${SLASHED}/tests/../../outside/cart.test.ts`;
		const from = why(nodeMissing("./cart", importer));
		expect.soft(from.red).toBe(false);
		expect
			.soft(from.lines[0])
			.toMatch(`(path escapes the repository: ${importer})`);
	});

	it("a ../ that escapes the repository root fails closed", () => {
		const judged = why(nodeMissing("../../../src/cart"));
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toMatch(
			/\(path escapes the repository: \.\.\/\.\.\/\.\.\/src\/cart\)$/,
		);
	});

	it("example 5: a syntax or transform error, and a runtime throw while loading", () => {
		for (const failure of [
			"Transform failed with 1 error:",
			"SyntaxError: Unexpected token '}'",
			"boom at load",
			"ENOENT: no such file or directory, open 'C:\\x\\src\\thing'",
		]) {
			const judged = why(failure);
			expect.soft(judged.red, failure).toBe(false);
			expect
				.soft(judged.lines[0], failure)
				.toBe(
					`load-error: tests/cart.test.ts: ${failure} (not an import of something the slice adds)`,
				);
		}
	});
});

describe("JS import red: a path Vitest writes from the Vite root (a file that calls vi.mock)", () => {
	const MOCK = 'vi.mock("../src/rate", () => ({}));\n';
	/** The judgement of `/src/cart`, or `spec`, missing from a spec holding `imports`. */
	const rooted = (
		imports,
		{ spec = "/src/cart", at = "tests/cart.test.ts", added = "src/cart.ts" },
	) =>
		judgeOne(
			load("tests/cart.test.ts", nodeMissing(spec, `${SLASHED}/${at}`)),
			treesOf({ added: { [added]: "", [at]: `${imports}\n${MOCK}` } }),
		);

	it.each([
		["the run folder is the root", 'import { cart } from "../src/cart";', {}],
		[
			"a .js specifier of an added .ts file",
			'import { cart } from "../src/cart.js";',
			{ spec: "/src/cart.js" },
		],
		[
			"the root is a subfolder",
			'import { cart } from "../src/cart";',
			{ at: "app/tests/cart.test.ts", added: "app/src/cart.ts" },
		],
		[
			"the file is beside a root that is a subfolder",
			'import { cart } from "../../lib/cart";',
			{
				spec: "/lib/cart",
				at: "packages/app/cart.test.ts",
				added: "lib/cart.ts",
			},
		],
	])("red, the added file named: %s", (_name, imports, options) => {
		const judged = rooted(imports, options);
		expect(judged.lines[0]).toContain(
			`(the slice adds ${options.added ?? "src/cart.ts"})`,
		);
		expect(judged.red).toBe(true);
	});

	it("a misspelt ../ that Vite cuts at its root is not red, though the cut path names an added file", () => {
		const judged = rooted('import { cart } from "../../src/cart";', {});
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toContain(
			"(path escapes the repository: ../../src/cart)",
		);
	});

	it("two specifiers of the file that could both be the path are not red: which one is missing cannot be told", () => {
		const judged = rooted(
			'import { cart } from "../../src/cart";\nvi.mock("../src/cart");',
			{ at: "app/tests/cart.test.ts", added: "app/src/cart.ts" },
		);
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toContain(
			"(/src/cart could be ../../src/cart or ../src/cart)",
		);
	});

	it.each([
		["a path no relative import of the file names", 'import "/src/cart";'],
		["a path only a longer name ends in", 'import "../src/mycart";'],
		[
			"a path the file writes itself, beside a relative one",
			'import "/src/cart";\nvi.mock("../src/cart");',
		],
	])("%s stays an absolute path outside the scratch copy", (_name, imports) => {
		const judged = rooted(imports, {});
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toContain(
			"(absolute path outside the scratch copy: /src/cart)",
		);
	});

	it("a module that exists at the base, or that the slice does not add, is not red", () => {
		const imports = 'import { cart } from "../src/cart";';
		expect(rooted(imports, { added: "src/other.ts" }).lines[0]).toContain(
			"(not a file the slice adds: src/cart)",
		);
		const spec = "tests/cart.test.ts";
		const judged = judgeOne(
			load(spec, nodeMissing("/src/cart")),
			treesOf({
				base: { "src/cart.cts": "" },
				added: { "src/cart.ts": "", [spec]: imports },
			}),
		);
		expect(judged.red).toBe(false);
		expect(judged.lines[0]).toContain("(exists at the base: src/cart.cts)");
	});
});

describe("JS import red: a native ESM missing export (precedence 3)", () => {
	const missingExport = (name) =>
		`SyntaxError: The requested module '../src/cart.js' does not provide an export named '${name}'`;
	const trees = treesOf({
		base: { "src/cart.ts": "export const cart = 1;\n" },
		changed: {
			"src/cart.ts": "export const cart = 1;\nexport const newFn = () => 2;\n",
		},
	});

	it("a name the slice adds to that file is red", () => {
		const judged = judgeOne(
			load("tests/cart.test.ts", missingExport("newFn")),
			trees,
		);
		expect(judged.red).toBe(true);
		expect(judged.lines[0]).toMatch(
			/\(the slice adds newFn in src\/cart\.ts\)$/,
		);
	});

	it("W3a S1b: err.message's form, without its 'SyntaxError: ' prefix, is read too", () => {
		const message = missingExport("newFn").slice("SyntaxError: ".length);
		const judged = judgeOne(load("tests/cart.test.ts", message), trees);
		expect(judged.lines).toEqual([
			`load-error: tests/cart.test.ts: ${message} (the slice adds newFn in src/cart.ts)`,
		]);
	});

	it("a name the base file already has, or one the slice never adds, is not red", () => {
		for (const name of ["cart", "other"]) {
			const judged = judgeOne(
				load("tests/cart.test.ts", missingExport(name)),
				trees,
			);
			expect.soft(judged.red, name).toBe(false);
			expect
				.soft(judged.lines[0], name)
				.toMatch(`(${name} is not a name the slice adds to src/cart.ts)`);
		}
	});
});

describe("JS import red: a run of several load records (per-file judging)", () => {
	it("example 14: an import red and a syntax error: only the import red file is red, and the run is not", () => {
		const judged = judgeJsLoads(
			[
				load("tests/cart.test.ts", nodeMissing("../src/cart")),
				load("tests/broken.test.ts", "SyntaxError: Unexpected token '}'"),
			],
			{ trees: CART_ADDED, scratch: SCRATCH, runPrefix: "" },
		);
		expect(judged.red).toBe(false);
		expect(judged.redFiles).toEqual(new Set(["tests/cart.test.ts"]));
		expect(judged.lines).toHaveLength(2);
		expect(judged.lines[1]).toMatch(/^load-error: tests\/broken\.test\.ts: /);
	});

	it("no load record is never red", () => {
		expect(
			judgeJsLoads([], { trees: CART_ADDED, scratch: SCRATCH, runPrefix: "" }),
		).toEqual({
			red: false,
			redFiles: new Set(),
			lines: [],
		});
	});
});

describe("issue #11: un-overlaid JS/TS test-support files are not import red", () => {
	it("missing newly added support file in notOverlaid is not red and names --support", () => {
		const trees = treesOf({
			added: { "tests/helpers.ts": "export const newStub = () => 2;\n" },
		});
		const failure =
			'Error: Failed to resolve import "./helpers.ts" from "tests/mod.test.ts". Does the file exist?';
		const judged = judgeJsLoads([load("tests/mod.test.ts", failure)], {
			trees,
			scratch: SCRATCH,
			runPrefix: "",
			notOverlaid: ["tests/helpers.ts"],
		});
		expect(judged).toEqual({
			red: false,
			redFiles: new Set(),
			lines: [
				`load-error: tests/mod.test.ts: ${failure} (un-overlaid test-support file tests/helpers.ts: re-run with --support tests/helpers.ts)`,
			],
		});
	});

	it("missing newly added export in existing support file in notOverlaid is not red and names --support", () => {
		const trees = treesOf({
			base: { "tests/helpers.ts": "export const old = () => 0;\n" },
			changed: {
				"tests/helpers.ts":
					"export const old = () => 0;\nexport const newStub = () => 2;\n",
			},
		});
		const failure =
			"SyntaxError: The requested module './helpers.ts' does not provide an export named 'newStub'";
		const judged = judgeJsLoads([load("tests/mod.test.ts", failure)], {
			trees,
			scratch: SCRATCH,
			runPrefix: "",
			notOverlaid: ["tests/helpers.ts"],
		});
		expect(judged).toEqual({
			red: false,
			redFiles: new Set(),
			lines: [
				`load-error: tests/mod.test.ts: ${failure} (un-overlaid test-support file tests/helpers.ts: re-run with --support tests/helpers.ts)`,
			],
		});
	});

	it("missing production export from src/mod.ts still returns red: true when not in notOverlaid", () => {
		const trees = treesOf({
			base: {
				"src/mod.ts": "export const old = () => 0;\n",
				"tests/helpers.ts": "export const helper = () => 0;\n",
			},
			changed: {
				"src/mod.ts":
					"export const old = () => 0;\nexport const value = () => 2;\n",
				"tests/helpers.ts":
					"export const helper = () => 0;\nexport const newStub = () => 2;\n",
			},
		});
		const failure =
			"SyntaxError: The requested module '../src/mod.ts' does not provide an export named 'value'";
		const judged = judgeJsLoads([load("tests/mod.test.ts", failure)], {
			trees,
			scratch: SCRATCH,
			runPrefix: "",
			notOverlaid: ["tests/helpers.ts"],
		});
		expect(judged).toEqual({
			red: true,
			redFiles: new Set(["tests/mod.test.ts"]),
			lines: [
				`load-error: tests/mod.test.ts: ${failure} (the slice adds value in src/mod.ts)`,
			],
		});
	});

	it("un-overlaid support file under src/ (added file and added export) says when --support takes it", () => {
		const addedTrees = treesOf({
			added: { "src/testing/helpers.ts": "export const newStub = () => 2;\n" },
		});
		const missingFile =
			'Error: Failed to resolve import "../src/testing/helpers.ts" from "tests/mod.test.ts". Does the file exist?';
		const judgedAdded = judgeJsLoads([load("tests/mod.test.ts", missingFile)], {
			trees: addedTrees,
			scratch: SCRATCH,
			runPrefix: "",
			notOverlaid: ["src/testing/helpers.ts"],
		});
		expect(judgedAdded).toEqual({
			red: false,
			redFiles: new Set(),
			lines: [
				`load-error: tests/mod.test.ts: ${missingFile} (un-overlaid test-support file src/testing/helpers.ts: --support src/testing/helpers.ts overlays it when only tests use it or the slice's contract names it)`,
			],
		});
		expect(judgedAdded.lines[0]).not.toContain("re-run with --support");

		const exportTrees = treesOf({
			base: { "src/testing/helpers.ts": "export const old = () => 0;\n" },
			changed: {
				"src/testing/helpers.ts":
					"export const old = () => 0;\nexport const newStub = () => 2;\n",
			},
		});
		const missingExport =
			"SyntaxError: The requested module '../src/testing/helpers.ts' does not provide an export named 'newStub'";
		const judgedExport = judgeJsLoads(
			[load("tests/mod.test.ts", missingExport)],
			{
				trees: exportTrees,
				scratch: SCRATCH,
				runPrefix: "",
				notOverlaid: ["src/testing/helpers.ts"],
			},
		);
		expect(judgedExport).toEqual({
			red: false,
			redFiles: new Set(),
			lines: [
				`load-error: tests/mod.test.ts: ${missingExport} (un-overlaid test-support file src/testing/helpers.ts: --support src/testing/helpers.ts overlays it when only tests use it or the slice's contract names it)`,
			],
		});
		expect(judgedExport.lines[0]).not.toContain("re-run with --support");
	});
});
