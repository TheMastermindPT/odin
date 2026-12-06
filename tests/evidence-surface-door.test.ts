// evidence-surface-door.test.ts: the Evidence Card's `danger:` door with the public
// surface (W4g A, W4 fix 3): a removed public name is a one-way door, an added one is
// listed; a surface that went unseen (odin surface threw, a manifest is broken, a
// non-internal module's names were guessed) is an unknown door, or keeps its why
// behind a one-way door, and folds the verdict to uncertain. Seams: bin/odin spawned in
// fixture repositories (tests/helpers/evidence.ts), never the real gh.

import { afterEach, describe, expect, it } from "vitest";
import {
	callEvidence,
	cleanupEvidenceFixtures,
	evidenceRepo,
	ghWorld,
} from "./helpers/evidence.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);

afterEach(cleanupEvidenceFixtures);

const evidence = (cwd: string, args: readonly string[]) =>
	callEvidence(args, cwd, ghWorld().env({}));

const RANGE = ["--base", "main", "--head", "HEAD"];
const FAIL_ON_FAILED = [...RANGE, "--fail-on", "failed"];

const okCard = (res: ReturnType<typeof callEvidence>) => {
	expect(res.env.status, res.env.summary).toBe("ok");
	const data = res.env.data;
	if (data === null) throw new Error("ok envelope without data");
	return data;
};

/** A feature branch whose main already holds `files`. */
const mergedRepo = (files: Record<string, string>) => {
	const r = evidenceRepo();
	r.commit("feat: lib\n", files);
	r.git("switch", "-q", "main");
	r.git("merge", "-q", "--ff-only", "feat/x");
	r.git("switch", "-q", "feat/x");
	return r;
};

/** Commits a gitlink at `path`: `git show` cannot read it. */
const commitGitlink = (r: ReturnType<typeof evidenceRepo>, path: string) => {
	r.git(
		"update-index",
		"--add",
		"--cacheinfo",
		`160000,${"1".repeat(40)},${path}`,
	);
	r.git("commit", "-q", "-m", "feat: link");
};

const MIGRATION = {
	"db/migrations/001_init.sql": "create table t (id int);\n",
};

const LIB = "export const a = 1;\n";
const GROWN = "export const a = 1;\nexport const b = 2;\n";

type DangerSeen = { door: string; why?: string };

const dangerOf = (res: ReturnType<typeof callEvidence>) =>
	okCard(res).card.danger as DangerSeen;

describe("odin evidence: the public surface door", () => {
	it(
		"W4g A: a removed public export makes the door one-way; an added one is listed",
		() => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": "export const a = 1;\nexport const b = 2;\n",
			});
			r.commit("feat: change lib\n", {
				"src/index.js": "export const a = 1;\nexport const c = 3;\n",
			});
			const { card, markdown } = okCard(evidence(r.dir, RANGE));
			expect(card.danger).toEqual({
				door: "one-way",
				paths: [
					{
						path: "src/index.js",
						kinds: ["public api removed", "public api added"],
					},
				],
			});
			expect(markdown).toContain(
				"  - `src/index.js`: public api removed, public api added",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 3 B: a deep module of a main-only package counts: added is listed, removed is one-way",
		() => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": "export const v = 1;\n",
				"src/deep.js": "export const d = 1;\n",
				"src/gone.js": "export const g = 1;\nexport const h = 2;\n",
			});
			r.commit("feat: grow\n", {
				"src/deep.js": "export const d = 1;\nexport const e = 2;\n",
			});
			expect(okCard(evidence(r.dir, RANGE)).card.danger).toEqual({
				door: "two-way",
				paths: [{ path: "src/deep.js", kinds: ["public api added"] }],
			});
			r.commit("feat: shrink\n", { "src/gone.js": "export const g = 1;\n" });
			expect(dangerOf(evidence(r.dir, RANGE)).door).toBe("one-way");
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: P1 a Python barrel's relative imports", () => {
	it(
		"a name dropped from a barrel __init__.py, core.py untouched, is one-way; one added is listed",
		() => {
			const r = mergedRepo({
				"pkg/__init__.py": "from .core import run, stop\n",
				"pkg/core.py": "def run(): pass\ndef stop(): pass\n",
			});
			r.commit("feat: shrink\n", {
				"pkg/__init__.py": "from .core import run\n",
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual({
				door: "one-way",
				paths: [{ path: "pkg/__init__.py", kinds: ["public api removed"] }],
			});
			r.commit("feat: regrow\n", {
				"pkg/__init__.py":
					"from .core import run\nfrom .core import stop\nfrom .core import run as go\n",
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual({
				door: "two-way",
				paths: [{ path: "pkg/__init__.py", kinds: ["public api added"] }],
			});
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: P6 a namespace re-export in two statements", () => {
	it(
		"under an exports map, removing an export from a module re-exported as a namespace is one-way",
		() => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ exports: { ".": "./src/index.ts" } }),
				"src/index.ts": 'import * as fmt from "./fmt";\nexport { fmt };\n',
				"src/fmt.ts": "export function pad() {}\nexport function trim() {}\n",
			});
			r.commit("feat: drop pad\n", {
				"src/fmt.ts": "export function trim() {}\n",
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual({
				door: "one-way",
				paths: [{ path: "src/fmt.ts", kinds: ["public api removed"] }],
			});
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: P3 tool config files are no API modules", () => {
	it.each([
		[
			"a tailwind.config.js edit in an app",
			"tailwind.config.js",
			'module.exports = { content: ["./src/**/*.tsx"] };\n',
			'module.exports = { content: ["./app/**/*.tsx"] };\n',
		],
		[
			"a value edit to a .dependency-cruiser.cjs",
			".dependency-cruiser.cjs",
			'module.exports = { forbidden: [{ name: "no-circular", severity: "error" }] };\n',
			'module.exports = { forbidden: [{ name: "no-circular", severity: "warn" }] };\n',
		],
	])(
		"%s stays two-way, with no surface row",
		(_, path, before, after) => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ name: "app", scripts: {} }),
				[path]: before,
			});
			r.commit("feat: tune\n", { [path]: after });
			const res = evidence(r.dir, RANGE);
			expect(dangerOf(res)).toEqual({ door: "two-way", paths: [] });
			expect(res.env.diagnostics.join("\n")).not.toContain(path);
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: an unseen surface is an unknown door", () => {
	it(
		"W4 fix 3 A, N5: a surface that throws is an unknown door on the card, exit 0 under --fail-on failed",
		() => {
			const r = evidenceRepo();
			r.commit("feat: lib\n", { "src/a.ts": LIB });
			commitGitlink(r, "src/mod.ts");
			const res = evidence(r.dir, FAIL_ON_FAILED);
			expect(res.status).toBe(0);
			const { card, markdown } = okCard(res);
			const danger = card.danger as DangerSeen;
			expect(danger.door).toBe("unknown");
			expect(danger.why).toMatch(/^odin surface failed: /);
			expect(card.line).toContain("· unknown door ·");
			expect(markdown).toContain(
				"- danger: unknown door: odin surface failed: ",
			);
			expect(res.env.verdict).not.toBe("acceptable");
			expect(res.env.diagnostics.join("\n")).toContain("surface: broken");
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 3 A, N5: a broken package.json holding a changed module is an unknown door, exit 0 under --fail-on failed",
		() => {
			const r = mergedRepo({ "package.json": "{ not json", "src/lib.ts": LIB });
			r.commit("feat: grow\n", { "src/lib.ts": GROWN });
			const res = evidence(r.dir, FAIL_ON_FAILED);
			expect(res.status).toBe(0);
			const { card, markdown } = okCard(res);
			const danger = card.danger as DangerSeen;
			expect(danger.door).toBe("unknown");
			expect(danger.why).toContain("package.json is not valid JSON");
			expect(markdown).toContain("- danger: unknown door: ");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["{ not json", "package.json is not valid JSON"],
		["[]", "package.json is not a JSON object"],
		[
			JSON.stringify({ exports: { ".": "./build/out.js" } }),
			"package.json names ./build/out.js, which maps to no tracked file",
		],
	])(
		"M7, N2, P2: an untouched broken manifest %s, with an export added to src/lib.ts, is an unknown door naming it",
		(manifest, why) => {
			const r = mergedRepo({ "package.json": manifest, "src/lib.ts": LIB });
			r.commit("feat: grow\n", { "src/lib.ts": GROWN });
			const res = evidence(r.dir, RANGE);
			const danger = dangerOf(res);
			expect(danger.door).toBe("unknown");
			expect(danger.why).toContain(why);
			expect(res.env.diagnostics.join("\n")).toContain(why);
		},
		TEST_TIMEOUT,
	);

	it(
		"a package.json `git show` cannot read is worded `cannot be read`, never `not valid JSON`",
		() => {
			const r = mergedRepo({ "src/lib.ts": LIB });
			r.commit("feat: grow\n", { "src/lib.ts": GROWN });
			// Committed last: a later commit's add would drop the gitlink.
			commitGitlink(r, "package.json");
			const danger = dangerOf(evidence(r.dir, RANGE));
			expect(danger.why).toContain("package.json cannot be read");
			expect(danger.why).not.toContain("not valid JSON");
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: an unseen surface behind a one-way door (M2)", () => {
	it.each([
		["", {}],
		[" and a migration added", MIGRATION],
	])(
		"M2: a PR that breaks package.json and edits src/lib.ts%s is one-way, uncertain, and names the unread manifest",
		(_, extra) => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ main: "src/lib.ts" }),
				"src/lib.ts": LIB,
			});
			r.commit("feat: break\n", {
				"package.json": "{ not json",
				"src/lib.ts": "export const a = 2;\n",
				...extra,
			});
			const res = evidence(r.dir, RANGE);
			const { card, markdown } = okCard(res);
			const danger = card.danger as DangerSeen;
			expect(danger.door).toBe("one-way");
			expect(danger.why).toContain("package.json is not valid JSON");
			expect(res.env.diagnostics.join("\n")).toContain(
				"package.json is not valid JSON",
			);
			expect(markdown).toContain("package.json is not valid JSON");
			expect(res.env.verdict).toBe("uncertain");
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"an untouched `{ not json` package.json",
			{ "package.json": "{ not json", "src/lib.ts": LIB },
			{ "src/lib.ts": GROWN },
			"package.json is not valid JSON",
		],
		[
			"a guessed pkg/__init__.py",
			{ "pkg/__init__.py": "from .impl import *\ndef run(): pass\n" },
			{
				"pkg/__init__.py":
					"from .impl import *\ndef run(): pass\ndef more(): pass\n",
			},
			"names guessed in pkg/__init__.py",
		],
	])(
		"N1: %s with a migration added is one-way, and a diagnostic still names the unseen surface",
		(_, base, change, why) => {
			const r = mergedRepo(base);
			r.commit("feat: grow\n", { ...change, ...MIGRATION });
			const res = evidence(r.dir, RANGE);
			const danger = dangerOf(res);
			expect(danger.door).toBe("one-way");
			expect(danger.why).toContain(why);
			expect(res.env.diagnostics.join("\n")).toContain(why);
		},
		TEST_TIMEOUT,
	);

	it(
		"N1, N5: a surface that throws, with a migration added, is one-way, `surface: broken`, and exit 0 under --fail-on failed",
		() => {
			const r = evidenceRepo();
			r.commit("feat: lib\n", { "src/a.ts": LIB, ...MIGRATION });
			commitGitlink(r, "src/mod.ts");
			const res = evidence(r.dir, FAIL_ON_FAILED);
			expect(res.status).toBe(0);
			const danger = dangerOf(res);
			expect(danger.door).toBe("one-way");
			expect(danger.why).toMatch(/^odin surface failed: /);
			expect(res.env.diagnostics.join("\n")).toContain("surface: broken");
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence: a seen surface stays two-way", () => {
	it.each([
		[
			"a root manifest naming no entry point (an app)",
			{ "package.json": JSON.stringify({ name: "app", scripts: {} }) },
		],
		[
			"a valid main-only root and a broken manifest holding no changed module",
			{
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": "export const v = 1;\n",
				"fixtures/bad/package.json": "{ nope",
			},
		],
	])(
		"N3: %s, with src/lib.ts gaining a name, stays two-way",
		(_, files) => {
			const r = mergedRepo({ ...files, "src/lib.ts": LIB });
			r.commit("feat: grow\n", { "src/lib.ts": GROWN });
			expect(okCard(evidence(r.dir, RANGE)).card.danger).toEqual({
				door: "two-way",
				paths: [{ path: "src/lib.ts", kinds: ["public api added"] }],
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"W4 fix 3 A: a body-only edit in a package with only main stays a two-way door",
		() => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": 'export * from "./util.js";\n',
				"src/util.js": "export function u() {\n\treturn 1;\n}\n",
				"src/deep.js": "export function d() {\n\treturn 1;\n}\n",
			});
			r.commit("feat: tune\n", {
				"src/util.js": "export function u() {\n\treturn 2;\n}\n",
				"src/deep.js":
					"export function d() {\n\treturn 2;\n}\nexport const e = 1;\n",
				"README.md": "docs\n",
			});
			expect(dangerOf(evidence(r.dir, RANGE)).door).toBe("two-way");
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"non-code targets (.css, a `*.svg` glob) are skipped: a body-only edit stays two-way",
			{
				".": "./dist/index.js",
				"./style.css": "./dist/style.css",
				"./icons/*": "./dist/icons/*.svg",
			},
			"src/internal.ts",
			{ door: "two-way", paths: [] },
		],
		[
			"a `*.js` glob is kept: a module under it dropping an export is one-way",
			{ ".": "./dist/index.js", "./features/*": "./dist/features/*.js" },
			"src/features/a.ts",
			{
				door: "one-way",
				paths: [{ path: "src/features/a.ts", kinds: ["public api removed"] }],
			},
		],
		[
			"a missing extensionless code target is kept: the door is unknown, naming it",
			{ ".": "./dist/index.js", "./gone": "./dist/gone" },
			"src/internal.ts",
			{
				door: "unknown",
				why: expect.stringContaining(
					"package.json names ./dist/gone, which maps to no tracked file",
				),
				paths: [],
			},
		],
	])(
		"M4: exports map, %s",
		(_, exports, edited, danger) => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ exports }),
				"src/index.ts": "export const v = 1;\n",
				"src/internal.ts": "export function f() {\n\treturn 1;\n}\n",
				"src/features/a.ts":
					"export function f() {\n\treturn 1;\n}\nexport const g = 1;\n",
			});
			r.commit("feat: tune\n", {
				[edited]: "export function f() {\n\treturn 2;\n}\n",
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual(danger);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["index.js", "package.json names index.js, which maps to no tracked file"],
		[
			"expo-router/entry",
			"package.json names expo-router/entry, which maps to no tracked file",
		],
		[
			"build/out.js",
			"package.json names build/out.js, which maps to no tracked file",
		],
	])(
		"P2: an app whose main (%s) is missing, with no exports map, stays two-way on a body-only edit, with a note",
		(main, note) => {
			const r = mergedRepo({
				"package.json": JSON.stringify({ name: "app", main }),
				"src/lib.ts": "export function f() {\n\treturn 1;\n}\n",
			});
			r.commit("feat: tune\n", {
				"src/lib.ts": "export function f() {\n\treturn 2;\n}\n",
			});
			const res = evidence(r.dir, RANGE);
			expect(dangerOf(res)).toEqual({ door: "two-way", paths: [] });
			expect(res.env.diagnostics.join("\n")).toContain(note);
		},
		TEST_TIMEOUT,
	);

	it(
		"M6: a Flask-style package with no __all__: a body-only edit is two-way, a removed def is one-way",
		() => {
			const app = [
				"from flask import Flask",
				"app = Flask(__name__)",
				'@app.route("/")',
				"def index():",
				'    return "hi"',
				"def about():",
				'    return "about"',
				"",
			].join("\n");
			const r = mergedRepo({ "web/__init__.py": app });
			r.commit("feat: tune\n", {
				"web/__init__.py": app.replace('"hi"', '"hello"'),
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual({
				door: "two-way",
				paths: [],
			});
			r.commit("feat: drop about\n", {
				"web/__init__.py": app.split("def about")[0] ?? "",
			});
			expect(dangerOf(evidence(r.dir, RANGE))).toEqual({
				door: "one-way",
				paths: [{ path: "web/__init__.py", kinds: ["public api removed"] }],
			});
		},
		TEST_TIMEOUT,
	);
});
