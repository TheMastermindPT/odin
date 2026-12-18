// tests/test-graph.test.mjs — what a test reaches in this repository
// (scripts/dev/test-graph.mjs), which decides the tests `pnpm check:push` runs. First the
// edits a name match missed, on the real files; then each rule and each narrowing on
// small module trees.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { moduleFacts } from "../scripts/dev/module-paths.mjs";
import { reachOf, reachReason } from "../scripts/dev/test-graph.mjs";

const TMP = mkdtempSync(join(tmpdir(), "odin-test-graph-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const edited = (path) => ({ path, added: false, deleted: false });
const deleted = (path) => ({ path, added: false, deleted: true });

describe("edits that a name match missed, on this repository", () => {
	const facts = moduleFacts(
		join(dirname(fileURLToPath(import.meta.url)), ".."),
	);
	const reason = (test, change) =>
		reachReason(reachOf(facts, `tests/${test}`), change);

	it.each([
		["odin-reprove-red.test.mjs", "src/reprove-red.ts"],
		["graduate-prose.test.mjs", "src/reprove-red.ts"],
		["odin-reprove-red.test.mjs", "src/cli.ts"],
		["graduate-prose.test.mjs", "src/cli.ts"],
	])("a spawned CLI: %s runs for %s", (test, path) => {
		expect(reason(test, edited(path))).toMatch(/^reaches /);
	});

	it.each([
		["skill-frontmatter.test.mjs", "skills/changelog/SKILL.md"],
		["agent-model-aliases.test.mjs", "agents/artifacts-analyzer.md"],
	])("a scanned folder: %s runs for %s", (test, path) => {
		expect(reason(test, edited(path))).toMatch(/^reads /);
	});

	it.each(["w4h-prose.test.mjs", "skill-script-promises.test.mjs"])(
		"a root file read through a list or a scan: %s runs for README.md",
		(test) => {
			expect(reason(test, edited("README.md"))).toMatch(/^reads /);
		},
	);

	it("a spawned fixture: odin-cross runs for the fake agy its helper names", () => {
		expect(
			reason("odin-cross.test.ts", edited("tests/fixtures/cross/fake-agy.mjs")),
		).toMatch(/tests\/fixtures\/cross\/fake-agy\.mjs/);
	});
});

let trees = 0;
/** The reason `tests/a.test.mjs` of a tree holding `files` runs for `change`, or null. */
function why(files, change) {
	trees += 1;
	const dir = join(TMP, `t${trees}`);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	return reachReason(reachOf(moduleFacts(dir), "tests/a.test.mjs"), change);
}
const TEST = "tests/a.test.mjs";
const ROOT =
	'const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");\n';

describe("reachReason", () => {
	it("follows imports, also through a helper and for a deleted module", () => {
		const files = {
			[TEST]: 'import { h } from "./helpers/h.mjs";\n',
			"tests/helpers/h.mjs": 'export { m as h } from "../../src/m.ts";\n',
		};
		expect(why(files, deleted("src/m.ts"))).toBe(
			"reaches src/m.ts (from tests/helpers/h.mjs)",
		);
		expect(why(files, edited("src/other.ts"))).toBeNull();
	});

	it("follows a script named by a helper's constant into what that script imports", () => {
		const files = {
			[TEST]:
				'import { BIN } from "./helpers/h.mjs";\nspawnSync(process.execPath, [BIN]);\n',
			"tests/helpers/h.mjs":
				'export const BIN = fileURLToPath(new URL("../../bin/odin", import.meta.url));\n',
			"bin/odin": 'const { main } = await import("../src/main.ts");\n',
			"src/main.ts": "export const main = 1;\n",
		};
		expect(why(files, edited("src/main.ts"))).toBe(
			"reaches src/main.ts (from bin/odin)",
		);
	});

	it.each([
		['const c = createRequire(import.meta.url)("../config.cjs");\n'],
		[
			'const load = createRequire(import.meta.url);\nconst c = load("../config.cjs");\n',
		],
	])("follows a file a createRequire call loads: %s", (code) => {
		const files = { [TEST]: code, "config.cjs": "module.exports = {};\n" };
		expect(why(files, edited("config.cjs"))).toMatch(/^reaches config\.cjs/);
		expect(why(files, edited("other.cjs"))).toBeNull();
	});

	it("follows the scripts a test names when it runs them through a variable", () => {
		const names = 'for (const s of ["hooks/a.mjs"]) use(s);\n';
		const hooks = {
			"hooks/a.mjs": 'import { s } from "./shared.mjs";\n',
			"hooks/shared.mjs": "export const s = 1;\n",
		};
		const run = `${ROOT}const use = (s) => spawnSync(process.execPath, [join(ROOT, s)]);\n${names}`;
		const read = `${ROOT}const use = (s) => readFileSync(join(ROOT, s));\n${names}`;
		const shared = edited("hooks/shared.mjs");
		expect(why({ ...hooks, [TEST]: run }, shared)).toBe(
			"reaches hooks/shared.mjs (from hooks/a.mjs)",
		);
		expect(why({ ...hooks, [TEST]: read }, shared)).toBeNull();
	});

	it("takes a scanned folder whole, and nothing beside it", () => {
		const files = {
			[TEST]: `${ROOT}const AGENTS = join(ROOT, "agents");\nreaddirSync(AGENTS);\n`,
		};
		expect(why(files, edited("agents/x/y.md"))).toMatch(/^reads agents\//);
		expect(why(files, edited("agents-old/y.md"))).toBeNull();
	});

	it("takes the known folder of a path with an unknown part, and its known ending", () => {
		const files = {
			[TEST]: `${ROOT}const read = (n) => readFileSync(join(ROOT, "skills", n, "SKILL.md"));\n`,
		};
		expect(why(files, edited("skills/a/SKILL.md"))).toMatch(/^reads skills\//);
		expect(why(files, edited("skills/a/notes.md"))).toBeNull();
	});

	it("takes the whole repository when the bare root is handed to a command", () => {
		const scan = `${ROOT}execFileSync("git", ["ls-files"], { cwd: ROOT });\n`;
		expect(why({ [TEST]: scan }, edited("LICENSE"))).toMatch(
			/^reads the repository/,
		);
		expect(
			why(
				{ [TEST]: 'execFileSync("git", ["ls-files"]);\n' },
				edited("LICENSE"),
			),
		).toMatch(/^reads the repository/);
	});

	it("N2: a wholly unknown path counts when the test spells the file or its folder", () => {
		const read = `${ROOT}const read = (rel) => readFileSync(join(ROOT, rel));\n`;
		const listed = `${read}for (const p of ["README.md"]) read(p);\n`;
		const built = `${read}read(\`docs/\${name}.md\`);\n`;
		expect(why({ [TEST]: listed }, edited("README.md"))).toMatch(/^reads/);
		expect(why({ [TEST]: built }, edited("docs/x.md"))).toMatch(/^reads/);
		expect(why({ [TEST]: listed }, edited("src/m.ts"))).toBeNull();
	});

	it("N2: a bare folder name spells a folder to scan, never a file to read", () => {
		const use = (call) =>
			`${ROOT}for (const d of ["src"]) ${call}(join(ROOT, d));\n`;
		const change = edited("src/m.ts");
		expect(why({ [TEST]: use("readdirSync") }, change)).toMatch(/^reads/);
		expect(why({ [TEST]: use("walk") }, change)).toMatch(/^reads/);
		expect(why({ [TEST]: use("readFileSync") }, change)).toBeNull();
	});

	it("N6: the root only compared with or cut out of a text is not a scan", () => {
		const texts = `${ROOT}said.replaceAll(ROOT, "<root>");\nfull.slice(ROOT.length);\n`;
		expect(why({ [TEST]: texts }, edited("LICENSE"))).toBeNull();
		const handed = `${ROOT}walk(ROOT);\n`;
		expect(why({ [TEST]: handed }, edited("LICENSE"))).toMatch(/^reads/);
	});

	it("N3: a followed script's working folder is not a scan", () => {
		const files = {
			[TEST]: `${ROOT}spawnSync(process.execPath, [join(ROOT, "scripts/x.mjs")], { cwd: ROOT });\n`,
		};
		expect(why(files, edited("scripts/x.mjs"))).toMatch(/^reaches/);
		expect(why(files, edited("LICENSE"))).toBeNull();
	});

	it("N4: an existence check counts for an added or deleted file, not an edit", () => {
		const files = {
			[TEST]: `${ROOT}const has = (n) => existsSync(join(ROOT, "skills", n, "SKILL.md"));\n`,
		};
		expect(why(files, edited("skills/a/SKILL.md"))).toBeNull();
		expect(why(files, deleted("skills/a/SKILL.md"))).toMatch(/^reads skills/);
		expect(
			why(files, { path: "skills/b/SKILL.md", added: true, deleted: false }),
		).toMatch(/^reads skills/);
	});

	it("N4: also for a path known in full", () => {
		const files = {
			[TEST]: `${ROOT}existsSync(join(ROOT, "docs", "a.md"));\n`,
		};
		expect(why(files, edited("docs/a.md"))).toBeNull();
		expect(why(files, deleted("docs/a.md"))).toMatch(/^reads docs\/a\.md/);
	});

	it("follows an import whose specifier ends in an unknown query or part", () => {
		const files = {
			[TEST]:
				"await import(`../src/a.mjs?v=${n}`);\nawait import(`../hooks/${name}.mjs`);\n",
		};
		expect(why(files, edited("src/a.mjs"))).toMatch(/^reaches/);
		expect(why(files, edited("hooks/b.mjs"))).toMatch(/^reads hooks/);
	});

	it("N5: a product module's own root is a location, its folders still count", () => {
		const files = {
			[TEST]: 'import "../src/m.mjs";\n',
			"src/m.mjs": `${ROOT}export const at = { root: ROOT };\nreaddirSync(join(ROOT, "agents"));\n`,
		};
		expect(why(files, edited("LICENSE"))).toBeNull();
		expect(why(files, edited("agents/a.md"))).toMatch(/^reads agents/);
	});

	it("takes a path a test names, but not a root file's bare name", () => {
		const files = { [TEST]: 'put(dir, ["README.md", "docs/a.md"]);\n' };
		expect(why(files, edited("docs/a.md"))).toBe("names docs/a.md");
		expect(why(files, edited("README.md"))).toBeNull();
	});

	it("picks a test that names a fixture's folder", () => {
		const files = { [TEST]: 'const F = "fixtures/zoo/case";\n' };
		expect(why(files, edited("tests/fixtures/zoo/data.json"))).toBe(
			"names fixtures/zoo",
		);
	});
});

describe("N1: the commands behind bin/odin", () => {
	const tree = (body) => ({
		[TEST]: `const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));\n${body}`,
		"bin/odin": 'await import("../src/cli.ts");\n',
		"src/cli.ts":
			'import { a } from "./alpha.ts";\nimport { b } from "./beta.ts";\nimport { c } from "./shared.ts";\n',
		"src/alpha.ts": 'export const a = { name: "alpha" };\n',
		"src/beta.ts": 'export const b = { name: "beta" };\n',
		"src/shared.ts": "export const c = 1;\n",
	});

	it("a test naming one command reaches it and what is shared, not the others", () => {
		const files = tree('spawnSync(ODIN, ["alpha", "--help"]);\n');
		expect(why(files, edited("src/alpha.ts"))).toMatch(/^reaches/);
		expect(why(files, edited("src/shared.ts"))).toMatch(/^reaches/);
		expect(why(files, edited("src/beta.ts"))).toBeNull();
	});

	it("a test that looks its own command up in the whole help reaches only that one", () => {
		const files = tree(
			'spawnSync(ODIN, ["alpha"]);\nspawnSync(ODIN, ["--help"]);\n',
		);
		expect(why(files, edited("src/alpha.ts"))).toMatch(/^reaches/);
		expect(why(files, edited("src/beta.ts"))).toBeNull();
	});

	it("a command module that another reached module imports still counts", () => {
		const files = {
			...tree('spawnSync(ODIN, ["alpha"]);\n'),
			"src/alpha.ts":
				'import { b } from "./beta.ts";\nexport const a = { name: "alpha" };\n',
		};
		expect(why(files, edited("src/beta.ts"))).toBe(
			"reaches src/beta.ts (from src/alpha.ts)",
		);
	});

	it.each([
		["names none", "spawnSync(ODIN, args);\n"],
		["only asks for the whole help", 'spawnSync(ODIN, ["--help"]);\n'],
		[
			"asks for the whole help of the script it spawns",
			'spawnSync(NODE, [String(ODIN), "--help"]);\nrun("alpha");\n',
		],
		[
			"loops over schemas",
			'spawnSync(ODIN, [name, "--schema"]);\nrun("alpha");\n',
		],
	])("a test that %s reaches every command", (_what, body) => {
		expect(why(tree(body), edited("src/beta.ts"))).toMatch(/^reaches/);
	});
});
