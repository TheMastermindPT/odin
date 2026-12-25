// tests/reprove-red-src-support.test.mjs: `--support` of a test helper kept inside a `src`
// folder. Overlaying production code would run the slice's own code in the run at the
// base and prove nothing, so only the developer can say that such a file is test support:
// a `Test support:` line of the slice's approved contract names it. Odin's own reading of
// who uses the file never allows it. It refuses the file when production code surely
// imports it, and names every use it cannot tell, for the developer to judge, in the
// result, in the proof record and when the slice is accepted. The recorder stands in for
// the runner, except in the cases that run the real Vitest.

import { readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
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
import { accept, on } from "./helpers/accept-fixtures.mjs";
import {
	passedAt,
	redAt,
	S1,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { runOdin } from "./helpers/odin.ts";
import { itReal } from "./helpers/real-ast-grep.ts";

afterEach(cleanup);

/** itReal for each row of `rows`, its first item in the title. */
const eachReal = (rows) => (test) => {
	for (const row of rows)
		itReal(JSON.stringify(row[0]), () => test(...row), TEST_TIMEOUT);
};

const FAKE = "src/rates/fake.ts";
const TEST = "tests/rates.test.ts";
const OLD = "export const rate = 1;\n";
const NEW = "export const rate = 2;\n";
const USES = 'import { rate } from "../src/rates/fake";\nvoid rate;\n';
const SLICE = ".odin/artifacts/features/demo/slices/01-s1.md";
const EXAMPLE = "  - Example: 1 -> 1.\n";
const lineOf = (...paths) =>
	`  - Test support: ${paths.map((path) => `\`${path}\``).join(", ")}\n`;

/** A slice file: `under` stands under its one behavior, `after` at its end. */
const contract = (under = "", after = "") =>
	`${sliceText({
		contracts: ["s1"],
		ids: ["B1"],
		branch: "main",
		buildBranch: "main",
	}).replace(EXAMPLE, () => EXAMPLE + under)}${after}`;

/** The developer's answer the cycle hook keeps, fresh, for the next approval. */
const answer = (repo) =>
	put(
		repo,
		".git/odin/last-answer.json",
		JSON.stringify({
			at: new Date().toISOString(),
			worktree: repo,
			session_id: "fixture",
			questions: [
				{ header: "Approve", question_sha256: "0".repeat(64), answer: "Yes" },
			],
		}),
	);

/** Writes the slice file and records its approval, answered by the developer. */
const approve = (repo, text) => {
	put(repo, SLICE, text);
	answer(repo);
	expect(recordApproval(join(repo, SLICE), ["s1"], repo)).toMatchObject({
		decision: "recorded",
	});
};

/** A repository with `base` committed, then `slice` (null deletes a path), its slice
    approved with the line `line`. */
const sliceOf = ({ base, slice, line }) => {
	const repo = newRepo();
	put(repo, ".gitignore", ".odin/\nnode_modules/\n");
	put(repo, "rec.mjs", RECORDER);
	for (const [path, text] of Object.entries(base)) put(repo, path, text);
	commitAll(repo, "base");
	for (const [path, text] of Object.entries(slice))
		text === null ? drop(repo, path) : put(repo, path, text);
	const commit = commitAll(repo, "slice");
	approve(repo, contract(line));
	return { repo, commit };
};

/** A slice changing the fake a test imports, with more files at the base (`base`) or in
    the slice. */
const rateSlice = ({ base = {}, slice = {} }, line = "") =>
	sliceOf({
		base: { [FAKE]: OLD, ...base },
		slice: { [FAKE]: NEW, [TEST]: USES, ...slice },
		line,
	});

const PY = "src/shop/testing/carts.py";
const pySlice = (base, line = "", path = PY) =>
	sliceOf({
		base: { [path]: "FAKE = 1\n", ...base },
		slice: {
			[path]: "FAKE = 2\n",
			"tests/test_cart.py": "from shop.testing.carts import FAKE\n",
		},
		line,
	});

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

const odin = (s, args) =>
	runOdin(["reprove-red", "--slice-file", SLICE, ...args], s.repo).json();
const overlay = (s, path) => odin(s, words(s, path));

const NOT_NAMED = "it names no such file";
const unnamed = (path, { why = NOT_NAMED, users = [] } = {}) =>
	`--support ${path}: a file inside src is overlaid only when the approved contract of the slice names it (${why}): add "  - Test support: \`${path}\`" under the behavior whose test needs it, and have the contract approved again${users.length ? `; it could also be used by ${users.join(", ")}` : ""}`;
const inUse = (path, user, where = "the base") =>
	`--support ${path}: production code uses it at ${where} (${user}), so it is never overlaid`;
const possible = (path, ...users) =>
	`support ${path} could also be used by ${users.join(", ")}`;

const refused = (envelope, why) => {
	expect(envelope.summary, JSON.stringify(envelope)).toBe(why);
	expect(envelope.verdict).toBe("broken");
	expect(envelope.data).toBe(null);
};
const taken = (envelope, path, ...notes) => {
	expect(envelope.data?.support_overlaid, JSON.stringify(envelope)).toEqual([
		path,
	]);
	expect(envelope.data.support_notes).toEqual(notes);
	for (const note of notes) expect(envelope.diagnostics).toContain(note);
};

describe("a file in src is support only when the slice's approved contract names it", () => {
	itReal(
		"a helper only tests import, its name saying so, is refused without the line and overlaid with it",
		() => {
			const base = { "src/old.test.ts": 'import "./rates/fake";\n' };
			refused(overlay(rateSlice({ base }), FAKE), unnamed(FAKE));
			taken(overlay(rateSlice({ base }, lineOf(FAKE)), FAKE), FAKE);
		},
		TEST_TIMEOUT,
	);

	itReal(
		"any changed file the line names and no production code imports is overlaid, one the slice adds too",
		() => {
			const added = "src/rates/table.ts";
			const files = { slice: { [added]: "export const one = 1;\n" } };
			const s = rateSlice(files, lineOf("src/other.ts", added));
			taken(overlay(s, added), added);
		},
		TEST_TIMEOUT,
	);

	itReal(
		"the line counts only in the approved contract: not added since, in the Developer Context, in a fix contract or in prose",
		() => {
			const s = rateSlice({});
			const line = lineOf(FAKE);
			const says = (why) => refused(overlay(s, FAKE), unnamed(FAKE, { why }));
			put(s.repo, SLICE, contract(line));
			says("the slice contract changed since it was approved");
			put(s.repo, SLICE, contract("", `\n- **Behavior B2**: x\n${line}`));
			says(NOT_NAMED);
			const fix = `\n### Test Contract: fix1\n\n- **Behavior B2**: It is so.\n${EXAMPLE}${line}`;
			put(s.repo, SLICE, contract("", fix));
			says(NOT_NAMED);
			approve(
				s.repo,
				contract().replace(
					"## Write set\n",
					(at) => `Test support: \`${FAKE}\`\n\n${at}`,
				),
			);
			says(NOT_NAMED);
			rmSync(join(s.repo, ".odin/evidence"), { recursive: true });
			put(s.repo, SLICE, contract(line));
			says("the slice contract has no approval");
		},
		TEST_TIMEOUT,
	);

	itReal(
		"an approval with no answer of the developer on record names nothing",
		() => {
			const s = rateSlice({});
			put(s.repo, SLICE, contract(lineOf(FAKE)));
			rmSync(join(s.repo, ".git/odin"), { recursive: true });
			recordApproval(join(s.repo, SLICE), ["s1"], s.repo);
			expect(overlay(s, FAKE).summary).toContain(
				"no human answer is on record for the approval",
			);
		},
		TEST_TIMEOUT,
	);

	itReal(
		"the helper on its own knows no contract, so it refuses",
		() => {
			const s = rateSlice({}, lineOf(FAKE));
			const run = runHelper(words(s, FAKE), s.repo);
			expect(run.status).toBe(2);
			const why =
				"no slice file tells which contract: name it with --slice-file";
			expect(run.stderr).toContain(unnamed(FAKE, { why }));
		},
		TEST_TIMEOUT,
	);
});

describe("production code that surely imports the file refuses it, with the line too", () => {
	const FAKES = { "src/fakes/index.ts": 'export * from "../rates/fake";\n' };
	eachReal([
		["an import", { "src/a.ts": 'import { rate } from "./rates/fake";\n' }],
		["an import with .js", { "src/a.ts": 'import "./rates/fake.js";\n' }],
		[
			"an import of the name `type`",
			{ "src/a.ts": 'import type from "./rates/fake";\n' },
		],
		["a re-export", { "src/a.ts": 'export * from "./rates/fake";\n' }],
		["a lazy import", { "src/a.ts": 'void import("./rates/fake");\n' }],
		[
			"a lazy import with its argument on the next line",
			{ "src/a.ts": 'void import(\n\t"./rates/fake"\n);\n' },
		],
		["a require", { "src/a.cjs": 'require("./rates/fake.ts");\n' }],
		[
			"an import after a comment on its line",
			{ "src/a.ts": '/* rates */ import "./rates/fake";\n' },
		],
		[
			"an import after an apostrophe in a string",
			{ "src/a.ts": 'const a = "it\'s"; import "./rates/fake";\n' },
		],
		[
			"an import in a component",
			{ "src/a.vue": '<script>\nimport "./rates/fake";\n</script>\n' },
			"src/a.vue:2",
		],
		["a script", { "scripts/a.ts": 'import "../src/rates/fake";\n' }],
		[
			"a barrel of fakes that production code imports",
			{ "src/a.ts": 'import "./fakes";\n', ...FAKES },
			"src/a.ts:1 through src/fakes/index.ts",
		],
		[
			"a mock outside src that production code imports",
			{
				"src/a.ts": 'import "../mocks/rates";\n',
				"mocks/rates.ts": 'export * from "../src/rates/fake";\n',
			},
			"src/a.ts:1 through mocks/rates.ts",
		],
	])((_name, base, user = `${Object.keys(base)[0]}:1`) => {
		// Gone in the slice: only the base shows it.
		const slice = Object.fromEntries(
			Object.keys(base).map((path) => [path, null]),
		);
		const why = inUse(FAKE, user);
		refused(overlay(rateSlice({ base, slice }), FAKE), why);
		refused(overlay(rateSlice({ base, slice }, lineOf(FAKE)), FAKE), why);
	});

	itReal(
		"an import the slice adds",
		() => {
			const slice = { "src/a.ts": 'import "./rates/fake";\n' };
			refused(
				overlay(rateSlice({ slice }, lineOf(FAKE)), FAKE),
				inUse(FAKE, "src/a.ts:1", "the commit"),
			);
		},
		TEST_TIMEOUT,
	);

	eachReal([
		["from shop.testing.carts import FAKE\n"],
		["import shop.testing.carts as carts\n"],
		["from shop.testing import (\n    other,\n    carts,\n)\n"],
		["from shop.testing import \\\n    carts\n"],
		["from .testing.carts import FAKE\n"],
		["from .testing import carts\n"],
	])((text) => {
		const s = pySlice({ "src/shop/main.py": text }, lineOf(PY));
		refused(overlay(s, PY), inUse(PY, "src/shop/main.py:1"));
	});

	itReal(
		"Python runs a package's __init__.py when production code imports a module of it",
		() => {
			const init = "src/shop/testing/__init__.py";
			const files = {
				"src/shop/testing/other.py": "",
				"src/shop/main.py": "import shop.testing.other\n",
			};
			const s = pySlice(files, lineOf(init), init);
			refused(overlay(s, init), inUse(init, "src/shop/main.py:1"));
		},
		TEST_TIMEOUT,
	);
});

describe("what surely does not run the file in production is no use of it", () => {
	eachReal([
		["a type import", { "src/a.ts": 'import type { R } from "./rates/fake";' }],
		["a type export", { "src/a.ts": 'export type { R } from "./rates/fake";' }],
		[
			"a type query",
			{ "src/a.ts": 'type R = typeof import("./rates/fake");\n' },
		],
		["a comment", { "src/a.ts": '// import "./rates/fake";\n' }],
		[
			"a file of the same name elsewhere",
			{ "lib/fake.ts": "", "lib/a.ts": 'import "./fake";\n' },
		],
		[
			"a pattern of another folder",
			{ "src/a.ts": "const at = (n) => import(`./pages/${n}.ts`);\n" },
		],
		[
			"a pattern of data files",
			{ "src/a.ts": "const at = (n) => import(`./rates/${n}.json`);\n" },
		],
		["a text for people", { "notes.md": "`src/rates/fake`\n" }],
		[
			"the runner's setup and a helper outside src",
			{
				"vitest.setup.ts": 'import "./src/rates/fake";\n',
				"tests/helpers.ts": USES,
			},
		],
		[
			"a package that is only for tests, re-exporting it",
			{
				"packages/test-utils/src/index.ts":
					'export * from "../../../src/rates/fake";\n',
			},
		],
	])((_name, base) => {
		taken(overlay(rateSlice({ base }, lineOf(FAKE)), FAKE), FAKE);
	});
});

describe("a use nobody can tell is named, and never decides", () => {
	eachReal([
		["an alias", { "src/a.ts": 'import "@/rates/fake";\n' }],
		["a Node subpath import", { "src/a.ts": 'import "#rates/fake";\n' }],
		[
			"a path put together",
			{ "src/a.ts": 'void import("./rates/" + kind + ".ts");\n' },
		],
		[
			"a require put together",
			{ "src/a.cjs": 'require("./rates/" + kind);\n' },
		],
		[
			"a computed import with its argument on the next line",
			{ "src/a.ts": "void import(\n\tname\n);\n" },
		],
		[
			"a glob with its pattern on the next line",
			{ "src/a.ts": 'import.meta.glob<R>(\n\t"./rates/*.ts",\n);\n' },
		],
		[
			"a template that ends in .js, which loads the .ts",
			{ "src/a.ts": "void import(`./rates/${kind}.js`);\n" },
		],
		[
			"a package entry",
			{ "package.json": '{ "main": "./src/rates/fake.ts" }' },
		],
		[
			"an import whose names are all types, which some compilers keep",
			{ "src/a.ts": 'import { type R } from "./rates/fake";\n' },
		],
		["a story", { "src/a.stories.tsx": 'import "./rates/fake";\n' }],
		[
			"a mock that production code imports by an alias",
			{
				"src/a.ts": 'import "@mocks/rates";\n',
				"mocks/rates.ts": 'export * from "../src/rates/fake";\n',
			},
			"src/a.ts:1 through mocks/rates.ts",
		],
	])((_name, base, user = `${Object.keys(base)[0]}:1`) => {
		refused(
			overlay(rateSlice({ base }), FAKE),
			unnamed(FAKE, { users: [user] }),
		);
		const named = overlay(rateSlice({ base }, lineOf(FAKE)), FAKE);
		taken(named, FAKE, possible(FAKE, user));
	});

	eachReal([
		["a plugin in a string", 'PLUGINS = ["shop.testing.carts"]\n', 1],
		[
			"a module name put together",
			'import importlib\nimportlib.import_module("shop.testing." + NAME)\n',
			2,
		],
		["a module name of its own", "import carts\n", 1],
	])((_name, text, line) => {
		const files = { "src/shop/main.py": text };
		const user = `src/shop/main.py:${line}`;
		refused(overlay(pySlice(files), PY), unnamed(PY, { users: [user] }));
		taken(overlay(pySlice(files, lineOf(PY)), PY), PY, possible(PY, user));
	});

	itReal(
		"a use only the base has says so, and a long list is cut",
		() => {
			const alias = 'import "@/rates/fake";\n';
			const gone = rateSlice(
				{ base: { "src/a.ts": alias }, slice: { "src/a.ts": null } },
				lineOf(FAKE),
			);
			const user = "src/a.ts:1 at the base";
			taken(overlay(gone, FAKE), FAKE, possible(FAKE, user));
			const base = Object.fromEntries(
				Array.from({ length: 24 }, (_, i) => [`src/m${i + 10}.ts`, alias]),
			);
			const [note] = overlay(rateSlice({ base }, lineOf(FAKE)), FAKE).data
				.support_notes;
			expect(note).toMatch(/ used by src\/m10\.ts:1, .* and 4 more$/);
		},
		TEST_TIMEOUT,
	);
});

describe("the note reaches the developer's decision", () => {
	itReal(
		"the proof record keeps it",
		() => {
			const base = { "src/a.ts": 'import "@/rates/fake";\n' };
			const s = rateSlice({ base }, lineOf(FAKE));
			overlay(s, FAKE);
			const folder = join(s.repo, ".git/odin/proof");
			const [shard] = readdirSync(folder);
			expect(
				JSON.parse(readFileSync(join(folder, shard), "utf-8")).support_notes,
			).toEqual([possible(FAKE, "src/a.ts:1")]);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin accept says it before the question, and refuses a contract that got the line after its approval",
		() => {
			const note = possible(FAKE, "src/a.ts:1");
			const w = world(tempDir());
			const check = () =>
				accept(w.dir, "--check", S1, "--commit", w.Y).envelope;
			passedAt(w.dir, w.Y, on(w));
			expect(check().data.decision).toBe("ready");
			expect(check().diagnostics).not.toContain(note);
			redAt(w.dir, w.Y, "B1", { ...on(w), support_notes: [note] });
			expect(check().data.decision).toBe("ready");
			expect(check().diagnostics).toContain(note);
			const added = sliceText().replace(EXAMPLE, () => EXAMPLE + lineOf(FAKE));
			put(w.dir, S1, added);
			expect(check().data.decision).toBe("refused");
			expect(JSON.stringify(check().data)).toContain("Test support");
		},
		TEST_TIMEOUT,
	);
});

describe("with the real Vitest", () => {
	const VITEST = join(
		dirname(fileURLToPath(import.meta.url)),
		"../node_modules/vitest",
	);
	/** `--expect green` on the slice's test, which only the new fake passes. */
	const pin = (base, line) => {
		const test = `import { expect, it } from "vitest";\n${USES}it("B1: rates", () => { expect(rate).toBe(2); });\n`;
		const s = rateSlice(
			{
				base: { "package.json": '{ "type": "module" }\n', ...base },
				slice: { [TEST]: test },
			},
			line,
		);
		put(s.repo, "node_modules/.keep", "");
		symlinkSync(VITEST, join(s.repo, "node_modules/vitest"), "junction");
		return odin(s, [
			...["--expect", "green", "--commit", s.commit],
			...["--test", `${TEST}::B1: rates`, "--support", FAKE],
			...["--link", "node_modules", "--"],
			...["node", "node_modules/vitest/vitest.mjs", "run"],
			...["--reporter=junit", "--outputFile={report}", "{tests}"],
		]);
	};

	itReal(
		"a pin that needs the new fake runs at the base once the contract names it",
		() => {
			const envelope = pin({}, lineOf(FAKE));
			expect(envelope.verdict, JSON.stringify(envelope)).toBe("acceptable");
			taken(envelope, FAKE);
		},
		TEST_TIMEOUT,
	);

	itReal(
		"a changed value that production code uses never passes as a pin of the old one",
		() => {
			const users = ["src/checkout.ts:1"];
			const alias = { "src/checkout.ts": 'import "#rates/fake";\n' };
			refused(pin(alias, ""), unnamed(FAKE, { users }));
			const plain = { "src/checkout.ts": 'import "./rates/fake";\n' };
			refused(pin(plain, lineOf(FAKE)), inUse(FAKE, users[0]));
		},
		TEST_TIMEOUT,
	);
});
