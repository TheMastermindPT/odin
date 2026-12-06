// odin-surface.test.ts: `odin surface --base <rev> --head <rev>` (W4g A): the public
// surface a range changes, read from git only. Each changed JS/TS or Python module lists
// its added and removed exported names; only modules that are package entry points, or
// re-exported from one, are public. Entry points that cannot be found make every module
// possibly public, never clean. Seams: runCli in-process on fixture repositories.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { surfaceCommand } from "../src/surface.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(cleanupEvidenceFixtures);

type Module = {
	readonly path: string;
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly kept: number;
	readonly guessed?: boolean;
	readonly exposure: string;
};

const surface = (cwd: string, base: string) => {
	const out = runCli(["surface", "--base", base, "--head", "HEAD"], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(surfaceCommand))).toEqual([]);
	return { exitCode: out.exitCode, env };
};

const moduleOf = (env: { data: { modules: Module[] } }, path: string) =>
	env.data.modules.find((m) => m.path === path);

/** A repository whose first feature commit holds `files`; returns it and that SHA. */
const repoWith = (files: Record<string, string>) => {
	const r = evidenceRepo();
	const start = r.commit("feat: start\n", files);
	return { ...r, start };
};

const PACKAGE = JSON.stringify({
	name: "lib",
	exports: { ".": "./dist/index.js" },
});

describe("odin surface: JS/TS modules", () => {
	it(
		"lists added and removed names of a public module and is uncertain on a removal",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts": 'export * from "./api";\nexport const version = 1;\n',
				"src/api.ts": "export function a() {}\nexport function b() {}\n",
				"src/util.ts": "export const u = 1;\nexport const w = 2;\n",
			});
			r.commit("feat: change\n", {
				"src/api.ts": "export function a() {}\nexport type C = 1;\n",
				"src/util.ts": "export const u = 1;\n",
			});
			const { exitCode, env } = surface(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.entry).toBe("known");
			expect(env.data.entry_points).toEqual(["src/index.ts"]);
			expect(moduleOf(env, "src/api.ts")).toEqual({
				path: "src/api.ts",
				added: ["C"],
				removed: ["b"],
				kept: 1,
				exposure: "public",
			});
			// M3: an end where a module is internal has no public names.
			expect(moduleOf(env, "src/util.ts")).toEqual({
				path: "src/util.ts",
				added: [],
				removed: [],
				kept: 0,
				exposure: "internal",
			});
			expect(env.summary).toContain("src/api.ts: b");
			expect(env.summary).not.toContain("util");
		},
		TIMEOUT,
	);

	it(
		"is acceptable when only an internal module lost names",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts": "export const version = 1;\n",
				"src/util.ts": "export const u = 1;\nexport const w = 2;\n",
			});
			r.commit("feat: change\n", {
				"src/index.ts": "export const version = 1;\nexport const more = 2;\n",
				"src/util.ts": "export const u = 1;\n",
			});
			const { exitCode, env } = surface(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(moduleOf(env, "src/index.ts")).toMatchObject({
				added: ["more"],
				removed: [],
				exposure: "public",
			});
			expect(moduleOf(env, "src/util.ts")?.exposure).toBe("internal");
		},
		TIMEOUT,
	);

	it(
		"names a changed `export *` without following it",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": 'export * from "./a.js";\n',
				"src/a.js": "export const a = 1;\n",
			});
			r.commit("feat: change\n", {
				"src/index.js": 'export * from "./b.js";\n',
				"src/b.js": "export const b = 1;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/index.js")).toMatchObject({
				added: ["* from ./b.js"],
				removed: ["* from ./a.js"],
				exposure: "public",
			});
			expect(moduleOf(env, "src/b.js")?.exposure).toBe("public");
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);

	it(
		"a removed second declarator is a removal; an unreadable binding marks the module guessed",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts": 'export * from "./api";\nexport * from "./odd";\n',
				"src/api.ts": "export const a = 1, b = 2;\n",
				"src/odd.ts": "export const o = 1;\n",
			});
			r.commit("feat: change\n", {
				"src/api.ts": "export const a = 1;\n",
				"src/odd.ts": "export const o = 1;\nexport const { [k]: v } = x;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/api.ts")).toMatchObject({ removed: ["b"] });
			expect(moduleOf(env, "src/odd.ts")).toMatchObject({
				guessed: true,
				exposure: "public",
			});
			expect(env.summary).toContain("names guessed in src/odd.ts");
		},
		TIMEOUT,
	);

	it(
		"M5: a CommonJS main that drops `b` from module.exports is guessed, so uncertain",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "index.js" }),
				"index.js":
					"function a() {}\nfunction b() {}\nmodule.exports = { a, b };\n",
			});
			r.commit("feat: drop b\n", {
				"index.js": "function a() {}\nmodule.exports = { a };\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "index.js")).toMatchObject({
				guessed: true,
				exposure: "public",
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toContain("names guessed in index.js");
		},
		TIMEOUT,
	);

	it(
		"a dotted module name keeps its full stem: `./api.v1` finds src/api.v1.ts",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({
					exports: { ".": "./dist/index.js", "./v2": "./dist/api.v2.js" },
				}),
				"src/index.ts": 'export * from "./api.v1";\n',
				"src/api.v1.ts": "export const a = 1;\nexport const b = 2;\n",
				"src/api.v2.ts": "export const c = 1;\nexport const d = 2;\n",
			});
			r.commit("feat: change\n", {
				"src/api.v1.ts": "export const a = 1;\n",
				"src/api.v2.ts": "export const c = 1;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(env.data.entry_points).toEqual(["src/api.v2.ts", "src/index.ts"]);
			expect(moduleOf(env, "src/api.v1.ts")).toMatchObject({
				removed: ["b"],
				exposure: "public",
			});
			expect(moduleOf(env, "src/api.v2.ts")).toMatchObject({
				removed: ["d"],
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"a deleted module lists all its names as removed",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts": 'export * from "./api";\n',
				"src/api.ts": "export const a = 1;\nexport class B {}\n",
			});
			rmSync(join(r.dir, "src", "api.ts"));
			r.commit("feat: drop api\n", { "src/index.ts": "export {};\n" });
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/api.ts")).toEqual({
				path: "src/api.ts",
				added: [],
				removed: ["B", "a"],
				kept: 0,
				exposure: "public",
			});
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);

	it(
		"with no entry point to be found, every module is possibly public and never clean",
		() => {
			const r = repoWith({
				"src/lib.ts": "export const a = 1;\n",
			});
			r.commit("feat: grow\n", {
				"src/lib.ts": "export const a = 1;\nexport const b = 2;\n",
			});
			const { exitCode, env } = surface(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.data.entry).toBe("unknown");
			expect(moduleOf(env, "src/lib.ts")).toMatchObject({
				added: ["b"],
				removed: [],
				exposure: "possibly public",
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics.join("\n")).toContain("entry");
		},
		TIMEOUT,
	);

	it.each([["dist/cjs/index.js"], ["dist/esm/index.js"]])(
		"P2: a main built under one dist folder (%s) finds src/index.ts",
		(main) => {
			const r = repoWith({
				"package.json": JSON.stringify({ main }),
				"src/index.ts": "export const a = 1;\n",
			});
			r.commit("feat: grow\n", {
				"src/index.ts": "export const a = 1;\nexport const b = 2;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(env.data.entry_points).toEqual(["src/index.ts"]);
			expect(env.data.entry).toBe("known");
			expect(moduleOf(env, "src/index.ts")?.exposure).toBe("public");
		},
		TIMEOUT,
	);

	it(
		"an entry point named in package.json that maps to no tracked file is unknown",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "build/out.js" }),
				"src/lib.ts": "export const a = 1;\n",
			});
			r.commit("feat: grow\n", { "src/lib.ts": "export const b = 2;\n" });
			const { env } = surface(r.dir, r.start);
			expect(env.data.entry).toBe("unknown");
			expect(moduleOf(env, "src/lib.ts")?.exposure).toBe("possibly public");
		},
		TIMEOUT,
	);
});

describe("odin surface: modules a fallback places are possibly public", () => {
	it(
		"a package with main but no exports map: a deep module is possibly public",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": "export const v = 1;\n",
				"src/deep.js": "export const a = 1;\nexport const b = 2;\n",
				"src/grow.js": "export const g = 1;\n",
			});
			r.commit("feat: change\n", {
				"src/deep.js": "export const a = 1;\n",
				"src/grow.js": "export const g = 1;\nexport const h = 2;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(env.data.entry).toBe("known");
			expect(moduleOf(env, "src/deep.js")).toMatchObject({
				removed: ["b"],
				exposure: "possibly public",
			});
			expect(moduleOf(env, "src/grow.js")).toMatchObject({
				added: ["h"],
				exposure: "possibly public",
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toContain("src/deep.js: b");
			expect(env.diagnostics.join("\n")).toContain("no exports map");
		},
		TIMEOUT,
	);

	it(
		"a deep module that only gained names, in a main-only package, is acceptable",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": "export const v = 1;\n",
				"src/grow.js": "export const g = 1;\n",
			});
			r.commit("feat: grow\n", {
				"src/grow.js": "export const g = 1;\nexport const h = 2;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/grow.js")?.exposure).toBe("possibly public");
			expect(env.data.entry).toBe("known");
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a package with types but no exports map: a deep module is possibly public",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ types: "src/index.d.ts" }),
				"src/index.d.ts": "export declare const v: number;\n",
				"src/deep.ts": "export const a = 1;\nexport const b = 2;\n",
			});
			r.commit("feat: change\n", { "src/deep.ts": "export const a = 1;\n" });
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/deep.ts")?.exposure).toBe("possibly public");
		},
		TIMEOUT,
	);

	it(
		"under an exports map, a module no entry point reaches stays internal",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({
					main: "src/index.js",
					exports: { ".": "./src/index.js" },
				}),
				"src/index.js": "export const v = 1;\n",
				"src/deep.js": "export const a = 1;\nexport const b = 2;\n",
			});
			r.commit("feat: change\n", { "src/deep.js": "export const a = 1;\n" });
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/deep.js")?.exposure).toBe("internal");
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a non-underscore Python submodule is possibly public; an underscore one stays internal",
		() => {
			const r = repoWith({
				"pkg/__init__.py": '__all__ = ["run"]\nfrom .core import run\n',
				"pkg/core.py": '__all__ = ["run"]\ndef run(): pass\n',
				"pkg/utils.py": '__all__ = ["a", "b"]\ndef a(): pass\ndef b(): pass\n',
				"pkg/sub/deep.py": '__all__ = ["d"]\ndef d(): pass\n',
				"pkg/_impl.py": '__all__ = ["h"]\ndef h(): pass\n',
				"pkg/_private/x.py": '__all__ = ["x"]\ndef x(): pass\n',
			});
			r.commit("feat: change\n", {
				"pkg/utils.py": '__all__ = ["a"]\ndef a(): pass\n',
				"pkg/sub/deep.py":
					'__all__ = ["d", "e"]\ndef d(): pass\ndef e(): pass\n',
				"pkg/_impl.py": "__all__ = []\n",
				"pkg/_private/x.py": "__all__ = []\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/utils.py")).toMatchObject({
				removed: ["b"],
				exposure: "possibly public",
			});
			expect(moduleOf(env, "pkg/sub/deep.py")?.exposure).toBe(
				"possibly public",
			);
			expect(moduleOf(env, "pkg/_impl.py")?.exposure).toBe("internal");
			expect(moduleOf(env, "pkg/_private/x.py")?.exposure).toBe("internal");
			expect(env.data.entry).toBe("known");
			expect(env.summary).toContain("pkg/utils.py: b");
		},
		TIMEOUT,
	);
});

describe("odin surface: entry points a range adds or removes", () => {
	it(
		"an exports entry removed from package.json alone removes its untouched module's names",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({
					exports: { ".": "./src/index.ts", "./extra": "./src/extra.ts" },
				}),
				"src/index.ts": "export const v = 1;\n",
				"src/extra.ts": "export const x = 1;\nexport class Y {}\n",
				"src/stays.ts": "export const s = 1;\n",
			});
			r.commit("feat: drop extra\n", {
				"package.json": JSON.stringify({ exports: { ".": "./src/index.ts" } }),
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/extra.ts")).toEqual({
				path: "src/extra.ts",
				added: [],
				removed: ["Y", "x"],
				kept: 0,
				exposure: "public",
			});
			expect(moduleOf(env, "src/index.ts")).toBeUndefined();
			expect(moduleOf(env, "src/stays.ts")).toBeUndefined();
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toContain("src/extra.ts: Y, x");
		},
		TIMEOUT,
	);

	it(
		"an exports entry moved to another module: the old one's names are removed, the new one's added",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ exports: "./src/a.js" }),
				"src/a.js": "export const a = 1;\n",
				"src/b.js": "export const b = 1;\n",
			});
			r.commit("feat: move main\n", {
				"package.json": JSON.stringify({ exports: "./src/b.js" }),
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/a.js")).toMatchObject({
				added: [],
				removed: ["a"],
				exposure: "public",
			});
			expect(moduleOf(env, "src/b.js")).toMatchObject({
				added: ["b"],
				removed: [],
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"M3: a re-export dropped from a Python module leaves a still importable module's names in place",
		() => {
			const r = repoWith({
				"pkg/__init__.py": '__all__ = ["Client"]\nfrom .api import Client\n',
				"pkg/api.py":
					'__all__ = ["Client"]\nfrom .util import slugify\nclass Client: pass\n',
				"pkg/util.py": '__all__ = ["slugify"]\ndef slugify(): pass\n',
			});
			r.commit("feat: drop util import\n", {
				"pkg/api.py": '__all__ = ["Client"]\nclass Client: pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/util.py")?.removed ?? []).toEqual([]);
			expect(env.summary).not.toContain("slugify");
		},
		TIMEOUT,
	);

	it(
		"M3: a Python module that becomes internal (renamed under `_`) is a removal",
		() => {
			const r = repoWith({
				"pkg/__init__.py": '__all__ = ["Client"]\nfrom .api import Client\n',
				"pkg/api.py": '__all__ = ["Client"]\nclass Client: pass\n',
				"pkg/util.py": '__all__ = ["slugify"]\ndef slugify(): pass\n',
			});
			rmSync(join(r.dir, "pkg", "util.py"));
			r.commit("feat: hide util\n", {
				"pkg/_util.py": '__all__ = ["slugify"]\ndef slugify(): pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/util.py")).toMatchObject({
				removed: ["slugify"],
				exposure: "possibly public",
			});
			expect(moduleOf(env, "pkg/_util.py")).toMatchObject({
				added: [],
				exposure: "internal",
			});
		},
		TIMEOUT,
	);

	it(
		"M3: under an exports map, a module that enters the public set and drops a name never public reports no removal",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ exports: { ".": "./src/index.ts" } }),
				"src/index.ts": "export const v = 1;\n",
				"src/util.ts": "export const helper = 1;\nexport const keep = 1;\n",
			});
			r.commit("feat: expose util\n", {
				"src/index.ts": 'export const v = 1;\nexport * from "./util";\n',
				"src/util.ts": "export const keep = 1;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/util.ts")).toMatchObject({
				added: ["keep"],
				removed: [],
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"M3: in a main-only package, a dropped re-export of a module a deep import still reaches is no removal",
		() => {
			const r = repoWith({
				"package.json": JSON.stringify({ main: "src/index.js" }),
				"src/index.js": 'export * from "./deep.js";\n',
				"src/deep.js": "export const d = 1;\n",
			});
			r.commit("feat: drop re-export\n", {
				"src/index.js": "export const v = 1;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/deep.js")?.removed ?? []).toEqual([]);
			expect(env.summary).not.toContain("src/deep.js");
		},
		TIMEOUT,
	);

	it(
		"a module both edited and dropped from the entry points loses all its earlier public names",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts": 'export * from "./api";\n',
				"src/api.ts": "export const a = 1;\nexport const b = 2;\n",
			});
			r.commit("feat: unexport api\n", {
				"src/index.ts": "export const v = 1;\n",
				"src/api.ts":
					"export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/api.ts")).toMatchObject({
				added: [],
				removed: ["a", "b"],
				exposure: "public",
			});
		},
		TIMEOUT,
	);
});

describe("odin surface: Python modules", () => {
	it(
		"reads __all__ in a package's public module; an internal module has no public names",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .core import run\n",
				"pkg/core.py":
					'__all__ = ["run", "stop"]\ndef run(): pass\ndef stop(): pass\n',
				"pkg/_impl.py": "def helper(): pass\n",
			});
			r.commit("feat: change\n", {
				"pkg/core.py": '__all__ = ["run"]\ndef run(): pass\ndef stop(): pass\n',
				"pkg/_impl.py": "def helper2(): pass\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(env.data.entry_points).toEqual(["pkg/__init__.py"]);
			expect(moduleOf(env, "pkg/core.py")).toEqual({
				path: "pkg/core.py",
				added: [],
				removed: ["stop"],
				kept: 1,
				exposure: "public",
			});
			expect(moduleOf(env, "pkg/_impl.py")).toEqual({
				path: "pkg/_impl.py",
				added: [],
				removed: [],
				kept: 0,
				exposure: "internal",
			});
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);

	it(
		"a child module imported by name (`from .subpkg import api`) is public; a symbol import adds none",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .subpkg import api\nfrom .core import Thing\n",
				"pkg/subpkg/__init__.py": "",
				"pkg/subpkg/api.py":
					'__all__ = ["a", "b"]\ndef a(): pass\ndef b(): pass\n',
				"pkg/core.py": '__all__ = ["Thing"]\nclass Thing: pass\n',
				"pkg/_hidden.py":
					'__all__ = ["h", "i"]\ndef h(): pass\ndef i(): pass\n',
			});
			r.commit("feat: change\n", {
				"pkg/subpkg/api.py": '__all__ = ["a"]\ndef a(): pass\n',
				"pkg/_hidden.py": '__all__ = ["h"]\ndef h(): pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/subpkg/api.py")).toMatchObject({
				removed: ["b"],
				exposure: "public",
			});
			expect(moduleOf(env, "pkg/_hidden.py")?.exposure).toBe("internal");
		},
		TIMEOUT,
	);

	it(
		"a module named in a parenthesised `from . import (...)` over lines is public",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from . import (\n    core,\n)\n",
				"pkg/core.py":
					'__all__ = ["run", "stop"]\ndef run(): pass\ndef stop(): pass\n',
			});
			r.commit("feat: change\n", {
				"pkg/core.py": '__all__ = ["run"]\ndef run(): pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/core.py")).toMatchObject({
				removed: ["stop"],
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"N8: a guess in a public module (a star import, no __all__) is uncertain even with nothing removed",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .impl import *\ndef run(): pass\n",
			});
			r.commit("feat: grow\n", {
				"pkg/__init__.py":
					"from .impl import *\ndef run(): pass\ndef more(): pass\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/__init__.py")).toMatchObject({
				added: ["more"],
				removed: [],
				guessed: true,
				exposure: "public",
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toContain("names guessed in pkg/__init__.py");
		},
		TIMEOUT,
	);
});

describe("odin surface: P1 a Python barrel's relative imports are its names", () => {
	it(
		"a re-exported name dropped from a barrel __init__.py, core.py untouched, is removed",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .core import run, stop\n",
				"pkg/core.py": "def run(): pass\ndef stop(): pass\n",
			});
			r.commit("feat: shrink\n", {
				"pkg/__init__.py": "from .core import run\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/__init__.py")).toEqual({
				path: "pkg/__init__.py",
				added: [],
				removed: ["stop"],
				kept: 1,
				exposure: "public",
			});
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);

	it(
		"a barrel __init__.py whose relative import is replaced by an assignment removes the imported name",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .core import run\n",
				"pkg/core.py": "def run(): pass\n",
			});
			r.commit("feat: replace\n", { "pkg/__init__.py": "VERSION = 1\n" });
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/__init__.py")).toMatchObject({
				added: ["VERSION"],
				removed: ["run"],
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"a relative import added to a barrel __init__.py is an added name",
		() => {
			const r = repoWith({
				"pkg/__init__.py": "from .core import run\n",
				"pkg/core.py": "def run(): pass\ndef stop(): pass\n",
			});
			r.commit("feat: grow\n", {
				"pkg/__init__.py": "from .core import run\nfrom .core import stop\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/__init__.py")).toMatchObject({
				added: ["stop"],
				removed: [],
				exposure: "public",
			});
		},
		TIMEOUT,
	);
});

const FLASK = [
	"from flask import Flask",
	"",
	"app = Flask(__name__)",
	"",
	"",
	'@app.route("/")',
	"def index():",
	'    return "hi"',
	"",
	"",
	'@app.route("/about")',
	"def about():",
	'    return "about"',
	"",
].join("\n");

describe("odin surface: M6 a Python module with no __all__ is read, not guessed", () => {
	it(
		"a Flask-style package with a body-only edit is acceptable",
		() => {
			const r = repoWith({ "web/__init__.py": FLASK });
			r.commit("feat: tune\n", {
				"web/__init__.py": FLASK.replace('"hi"', '"hello"'),
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "web/__init__.py")).toEqual({
				path: "web/__init__.py",
				added: [],
				removed: [],
				kept: 3,
				exposure: "public",
			});
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"removing a top-level def is a removal",
		() => {
			const r = repoWith({ "web/__init__.py": FLASK });
			r.commit("feat: drop about\n", {
				"web/__init__.py": FLASK.split('@app.route("/about")')[0] ?? "",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "web/__init__.py")).toMatchObject({
				removed: ["about"],
			});
			expect(moduleOf(env, "web/__init__.py")).not.toHaveProperty("guessed");
			expect(env.verdict).toBe("uncertain");
		},
		TIMEOUT,
	);
});

describe("odin surface: coverage pins (N6, N8, N9)", () => {
	it(
		"N6: a subpackage __init__.py dropping a name from __all__ is a possibly public removal",
		() => {
			const r = repoWith({
				"pkg/__init__.py": '__all__ = ["run"]\ndef run(): pass\n',
				"pkg/sub/__init__.py":
					'__all__ = ["a", "b"]\ndef a(): pass\ndef b(): pass\n',
			});
			r.commit("feat: shrink\n", {
				"pkg/sub/__init__.py": '__all__ = ["a"]\ndef a(): pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/sub/__init__.py")).toEqual({
				path: "pkg/sub/__init__.py",
				added: [],
				removed: ["b"],
				kept: 1,
				exposure: "possibly public",
			});
		},
		TIMEOUT,
	);

	it(
		"N8: `export const { a, b } = o` becoming `{ a }` removes b",
		() => {
			const r = repoWith({
				"package.json": PACKAGE,
				"src/index.ts":
					"const o = { a: 1, b: 2 };\nexport const { a, b } = o;\n",
			});
			r.commit("feat: shrink\n", {
				"src/index.ts": "const o = { a: 1, b: 2 };\nexport const { a } = o;\n",
			});
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "src/index.ts")).toEqual({
				path: "src/index.ts",
				added: [],
				removed: ["b"],
				kept: 1,
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"N9: a symbol import added to pkg/__init__.py adds no phantom module row",
		() => {
			const r = repoWith({
				"pkg/__init__.py": '__all__ = ["run"]\ndef run(): pass\n',
				"pkg/core.py": '__all__ = ["Thing"]\nclass Thing: pass\n',
			});
			r.commit("feat: re-export\n", {
				"pkg/__init__.py":
					'__all__ = ["run", "Thing"]\nfrom .core import Thing\ndef run(): pass\n',
			});
			const { env } = surface(r.dir, r.start);
			expect(env.data.modules.map((m: Module) => m.path)).toEqual([
				"pkg/__init__.py",
			]);
			expect(moduleOf(env, "pkg/core/Thing.py")).toBeUndefined();
		},
		TIMEOUT,
	);
});

describe("odin surface: Python crossings and loose modules (second coverage review)", () => {
	it.each([
		[
			"pkg/api.py",
			{
				"pkg/__init__.py": '__all__ = ["Client"]\nfrom .api import Client\n',
				"pkg/api.py":
					'__all__ = ["Client"]\nfrom ._util import slugify\nclass Client: pass\n',
			},
			{ "pkg/api.py": '__all__ = ["Client"]\nclass Client: pass\n' },
		],
		[
			"pkg/__init__.py",
			{
				"pkg/__init__.py":
					'__all__ = ["slugify"]\nfrom ._util import slugify\n',
			},
			{ "pkg/__init__.py": "__all__ = []\n" },
		],
	])(
		"dropping the only import of an untouched `_util` from %s makes it internal: its names are removed",
		(_, files, change) => {
			const r = repoWith({
				...files,
				"pkg/_util.py": '__all__ = ["slugify"]\ndef slugify(): pass\n',
			});
			r.commit("feat: drop util import\n", change);
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "pkg/_util.py")).toEqual({
				path: "pkg/_util.py",
				added: [],
				removed: ["slugify"],
				kept: 0,
				exposure: "public",
			});
		},
		TIMEOUT,
	);

	it(
		"a Python module no package holds: a dropped def is a possibly public removal",
		() => {
			const r = repoWith({ "app.py": "def a(): pass\ndef b(): pass\n" });
			r.commit("feat: drop b\n", { "app.py": "def a(): pass\n" });
			const { env } = surface(r.dir, r.start);
			expect(moduleOf(env, "app.py")).toEqual({
				path: "app.py",
				added: [],
				removed: ["b"],
				kept: 1,
				exposure: "possibly public",
			});
		},
		TIMEOUT,
	);
});

describe("odin surface: the command", () => {
	it("is listed by --help", () => {
		const help = JSON.parse(runCli(["--help"], { cwd: process.cwd() }).text);
		expect(help.data.commands.map((c: { name: string }) => c.name)).toContain(
			"surface",
		);
	});

	it(
		"a missing --base is a broken call",
		() => {
			const r = repoWith({ "a.ts": "export const a = 1;\n" });
			const out = runCli(["surface", "--head", "HEAD"], { cwd: r.dir });
			expect(out.exitCode).toBe(2);
			expect(JSON.parse(out.text).verdict).toBe("broken");
		},
		TIMEOUT,
	);
});
