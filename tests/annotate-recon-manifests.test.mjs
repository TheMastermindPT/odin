// tests/annotate-recon-manifests.test.mjs: the manifest facts annotate's recon helper
// reports (workspaces, declared dependencies, known config files). A manifest that does
// not parse is a distinct diagnostic and exit 1, never a manifest with no dependencies.

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	block,
	cleanRecon,
	header,
	headers,
	pkg,
	recon,
	repoWith,
	TIMEOUT,
} from "./helpers/recon-fixtures.mjs";

afterEach(cleanRecon);

describe("recon: manifest facts", () => {
	it(
		"a broken package.json is reported as broken, never as a package with no dependencies",
		() => {
			const dir = repoWith({
				"package.json": pkg({ name: "root", dependencies: { zod: "^3" } }),
				"packages/bad/package.json": '{ "name": "bad", "dependencies": {\n',
				"packages/bad/index.ts": "x\n",
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(header(res.stdout, "status")).toBe("broken");
			expect(res.stderr).toMatch(
				/^recon: broken: packages\/bad\/package\.json: invalid JSON \(.+\)\n$/,
			);
			const diagnostics = block(res.stdout, "diagnostics");
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0]).toMatch(
				/^broken\tpackages\/bad\/package\.json\tinvalid JSON \(/,
			);
			const listed = [
				...block(res.stdout, "manifests"),
				...block(res.stdout, "dependencies"),
				...block(res.stdout, "workspaces"),
			];
			expect(listed.filter((row) => row.includes("packages/bad"))).toEqual([]);
			// The counts and the readable manifests are still reported exactly.
			expect(block(res.stdout, "folders")).toContain(
				"packages/bad/\ttotal=2\tdirect=2",
			);
			expect(block(res.stdout, "dependencies")).toEqual([
				"package.json\tdependencies\tzod",
			]);
		},
		TIMEOUT,
	);

	it(
		"a package.json whose dependencies are not an object is broken too",
		() => {
			const dir = repoWith({
				"package.json": pkg({ name: "root", devDependencies: ["vitest"] }),
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: package.json: devDependencies is not an object\n",
			);
		},
		TIMEOUT,
	);

	it(
		"a pnpm workspace lists its packages by folder and name",
		() => {
			const dir = repoWith({
				"package.json": pkg({ name: "mono", private: true }),
				"pnpm-workspace.yaml":
					"packages:\n  - 'packages/*'\n  - \"apps/**\"\n  - '!apps/skip'\ncatalog:\n  zod: ^3\n",
				"packages/core/package.json": pkg({ name: "@mono/core" }),
				"apps/web/package.json": pkg({
					name: "@mono/web",
					dependencies: { "@mono/core": "workspace:*", react: "^19" },
				}),
				"apps/skip/package.json": pkg({ name: "@mono/skip" }),
				"tools/x/package.json": pkg({ name: "not-a-member" }),
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "workspaces")).toEqual([
				"apps/web\tname=@mono/web\tvia=pnpm-workspace.yaml",
				"packages/core\tname=@mono/core\tvia=pnpm-workspace.yaml",
			]);
			expect(block(res.stdout, "manifests")).toContain(
				"pnpm-workspace.yaml\tkind=pnpm-workspace",
			);
			expect(block(res.stdout, "dependencies")).toContain(
				"apps/web/package.json\tdependencies\t@mono/core, react",
			);
		},
		TIMEOUT,
	);

	it(
		"an npm workspace lists its packages by folder and name",
		() => {
			const dir = repoWith({
				"package.json": pkg({
					name: "mono",
					workspaces: ["packages/*"],
					devDependencies: { vitest: "^4", typescript: "^5" },
				}),
				"packages/a/package.json": pkg({ name: "a" }),
				"packages/b/package.json": pkg({}),
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "workspaces")).toEqual([
				"packages/a\tname=a\tvia=package.json",
				"packages/b\tname=(none)\tvia=package.json",
			]);
			expect(block(res.stdout, "manifests")).toContain(
				"package.json\tkind=npm\tname=mono",
			);
			expect(block(res.stdout, "dependencies")).toEqual([
				"package.json\tdevDependencies\tvitest, typescript",
			]);
		},
		TIMEOUT,
	);

	it(
		"names the known config files that exist, and no others",
		() => {
			const dir = repoWith({
				"tsconfig.json": "{}\n",
				"packages/a/tsconfig.build.json": "{}\n",
				"biome.json": "{}\n",
				".dependency-cruiser.cjs": "module.exports = {};\n",
				"knip.jsonc": "{}\n",
				"eslint.config.js": "export default [];\n",
				"vitest.config.mjs": "export default {};\n",
				"jest.config.ts": "export default {};\n",
				"src/config.ts": "x\n",
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "config-files")).toEqual([
				".dependency-cruiser.cjs\tkind=dependency-cruiser",
				"biome.json\tkind=biome",
				"eslint.config.js\tkind=eslint",
				"jest.config.ts\tkind=jest",
				"knip.jsonc\tkind=knip",
				"packages/a/tsconfig.build.json\tkind=tsconfig",
				"tsconfig.json\tkind=tsconfig",
				"vitest.config.mjs\tkind=vitest",
			]);
		},
		TIMEOUT,
	);

	it(
		"reads Cargo, pyproject and go.mod manifests, and a Cargo workspace",
		() => {
			const dir = repoWith({
				"Cargo.toml":
					'[workspace]\nmembers = [\n  "crates/*", # all crates\n]\n',
				"crates/cli/Cargo.toml":
					'[package]\nname = "cli"\nversion = "0.1.0"\n\n[dependencies]\nclap = { version = "4" }\nserde = "1"\n\n[dependencies.tokio]\nversion = "1"\n\n[dev-dependencies]\ninsta = "1"\n',
				"py/pyproject.toml":
					'[project]\nname = "svc"\ndependencies = [\n  "fastapi>=0.110",\n  "pydantic[email]",\n]\n\n[tool.poetry.dependencies]\npython = "^3.12"\nhttpx = "*"\n',
				"go/go.mod":
					"module example.com/svc\n\ngo 1.22\n\nrequire github.com/a/b v1.0.0\n\nrequire (\n\tgithub.com/c/d v1.2.0 // indirect\n\tgolang.org/x/e v0.1.0\n)\n",
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "workspaces")).toEqual([
				"crates/cli\tname=cli\tvia=Cargo.toml",
			]);
			expect(block(res.stdout, "manifests")).toEqual([
				"Cargo.toml\tkind=cargo",
				"crates/cli/Cargo.toml\tkind=cargo\tname=cli",
				"go/go.mod\tkind=go\tname=example.com/svc",
				"py/pyproject.toml\tkind=pyproject\tname=svc",
			]);
			expect(block(res.stdout, "dependencies")).toEqual([
				"crates/cli/Cargo.toml\tdependencies\tclap, serde, tokio",
				"crates/cli/Cargo.toml\tdev-dependencies\tinsta",
				"go/go.mod\trequire\tgithub.com/a/b, github.com/c/d, golang.org/x/e",
				"py/pyproject.toml\tproject.dependencies\tfastapi, pydantic",
				"py/pyproject.toml\ttool.poetry.dependencies\thttpx",
			]);
		},
		TIMEOUT,
	);

	it(
		"a TOML or go.mod manifest that does not parse is broken, never empty",
		() => {
			const dir = repoWith({
				"Cargo.toml": '[package]\nname = "x"\nthis is not toml\n',
				"py/pyproject.toml": '[project]\ndependencies = [\n  "a",\n',
				"go/go.mod": "go 1.22\n",
				"ws/pnpm-workspace.yaml": "packages:\n  apps: true\n",
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\tCargo.toml\tline 3: expected = after the key",
				"broken\tgo/go.mod\tno module line",
				"broken\tpy/pyproject.toml\tunterminated array from line 2",
				"broken\tws/pnpm-workspace.yaml\tpackages: is not a list",
			]);
			expect(block(res.stdout, "manifests")).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("recon: pnpm-workspace.yaml packages lists", () => {
	it(
		"reads list items written at column zero",
		() => {
			const dir = repoWith({
				"pnpm-workspace.yaml":
					"packages:\n- 'packages/*'\n# a comment\n- apps/*\nonlyBuiltDependencies:\n  - esbuild\n",
				"packages/core/package.json": pkg({ name: "core" }),
				"apps/web/package.json": pkg({ name: "web" }),
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "workspaces")).toEqual([
				"apps/web\tname=web\tvia=pnpm-workspace.yaml",
				"packages/core\tname=core\tvia=pnpm-workspace.yaml",
			]);
		},
		TIMEOUT,
	);

	it.each([
		["a block list with no items", "packages:\nonlyBuiltDependencies: []\n"],
		["a flow list of empty items", "packages: ['']\n"],
		["a key at the end of the file", "packages:\n"],
	])(
		"%s is broken, never an empty workspace",
		(_, text) => {
			const dir = repoWith({ "pnpm-workspace.yaml": text });
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\tpnpm-workspace.yaml\tpackages: has no entries",
			]);
		},
		TIMEOUT,
	);

	it.each([
		["at the end of the file", "packages: []\n"],
		[
			"with a comment, before another key",
			"packages: [ ] # none yet\n\n# more\nonlyBuiltDependencies:\n  - esbuild\n",
		],
	])(
		"an explicit empty flow list %s is a workspace with no members",
		(_, text) => {
			const dir = repoWith({
				"pnpm-workspace.yaml": text,
				"packages/a/package.json": pkg({ name: "a" }),
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "manifests")).toContain(
				"pnpm-workspace.yaml\tkind=pnpm-workspace",
			);
			expect(block(res.stdout, "workspaces")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"list items under an empty flow list are broken, never dropped",
		() => {
			const dir = repoWith({
				"pnpm-workspace.yaml": "packages: []\n  - packages/*\n",
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\tpnpm-workspace.yaml\tpackages: is not a list",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: TOML manifests", () => {
	it(
		"a dotted key names its first part, and an inline table is read as a table",
		() => {
			const dir = repoWith({
				"pyproject.toml":
					'[project]\nname = "root"\n\n[tool.uv]\nworkspace = { members = ["packages/*"], exclude = ["packages/old"] }\n',
				"packages/a/pyproject.toml": '[project]\nname = "a"\n',
				"packages/old/pyproject.toml": '[project]\nname = "old"\n',
				"crate/Cargo.toml":
					'[package]\nname = "c"\n\n[dependencies]\nserde.workspace = true\nclap = { version = "4", features = ["derive"] }\n"quoted-dep" = "1"\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "workspaces")).toEqual([
				"packages/a\tname=a\tvia=pyproject.toml",
			]);
			expect(block(res.stdout, "dependencies")).toEqual([
				"crate/Cargo.toml\tdependencies\tserde, clap, quoted-dep",
			]);
		},
		TIMEOUT,
	);

	it.each([
		["an empty value", "[dependencies]\nserde =\n", "line 2: missing value"],
		[
			"text after a value",
			'[dependencies]\nserde = "1" junk\n',
			"line 2: unexpected text after the value",
		],
		[
			"an unclosed array-table header",
			'[[bin]\nname = "x"\n',
			"line 1: expected ]] to close the table header",
		],
		[
			"an extra closing bracket on a header",
			"[package]]\n",
			"line 1: unexpected text after the table header",
		],
		[
			"a mismatched closer",
			"x = [1}\n",
			"line 1: expected , or ] in the array",
		],
		[
			"a line that is not a key = value",
			'[package]\nname = "x"\nthis is not toml\n',
			"line 3: expected = after the key",
		],
		[
			"an array open at the end of the file",
			'[package]\nkeywords = [\n  "a",\n',
			"unterminated array from line 2",
		],
		[
			"a one-line string that runs past the line end",
			'[package]\nname = "x\n',
			"line 2: unterminated string",
		],
	])(
		"%s is broken",
		(_, text, reason) => {
			const dir = repoWith({ "Cargo.toml": text });
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				`broken\tCargo.toml\t${reason}`,
			]);
		},
		TIMEOUT,
	);
});

describe("recon: every dependency section is its own row", () => {
	it(
		"Cargo target-specific and workspace dependency tables",
		() => {
			const dir = repoWith({
				"Cargo.toml":
					'[package]\nname = "c"\n\n[dependencies]\nanyhow = "1"\n\n[target.\'cfg(unix)\'.dependencies]\nlibc = "0.2"\n\n[target.x86_64-pc-windows-msvc.dev-dependencies]\nwinapi = "0.3"\n\n[workspace.dependencies]\nserde = "1"\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "dependencies")).toEqual([
				"Cargo.toml\tdependencies\tanyhow",
				"Cargo.toml\ttarget.'cfg(unix)'.dependencies\tlibc",
				"Cargo.toml\ttarget.x86_64-pc-windows-msvc.dev-dependencies\twinapi",
				"Cargo.toml\tworkspace.dependencies\tserde",
			]);
		},
		TIMEOUT,
	);

	it(
		"pyproject optional dependencies, dependency groups and poetry groups",
		() => {
			const dir = repoWith({
				"pyproject.toml":
					'[project]\nname = "p"\ndependencies = ["httpx>=0.27"]\n\n[project.optional-dependencies]\ndev = ["pytest>=8", "mypy"]\n\n[dependency-groups]\nlint = ["ruff", { include-group = "dev" }]\n\n[tool.poetry.dev-dependencies]\nblack = "*"\n\n[tool.poetry.group.docs.dependencies]\nmkdocs = "*"\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "dependencies")).toEqual([
				"pyproject.toml\tproject.dependencies\thttpx",
				"pyproject.toml\tproject.optional-dependencies.dev\tpytest, mypy",
				"pyproject.toml\tdependency-groups.lint\truff",
				"pyproject.toml\ttool.poetry.dev-dependencies\tblack",
				"pyproject.toml\ttool.poetry.group.docs.dependencies\tmkdocs",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: go.mod", () => {
	const head = "module example.com/svc\n\n";

	it(
		"reads requires next to replace and tool blocks",
		() => {
			const dir = repoWith({
				"go.mod": `${head}go 1.22\n\nrequire (\n\tgithub.com/a/b v1.0.0\n\t"golang.org/x/c" v0.1.0 // indirect\n)\n\nreplace (\n\tgithub.com/a/b => ../b\n)\n\ntool example.com/gen\n`,
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "dependencies")).toEqual([
				"go.mod\trequire\tgithub.com/a/b, golang.org/x/c",
			]);
		},
		TIMEOUT,
	);

	it.each([
		["a block", "module (\n\texample.com/root\n)\n"],
		[
			"a block with comments",
			"module( // why\n\t// the path\n\texample.com/root // here\n) // end\n",
		],
		["a quoted path", 'module "example.com/root" // why\n'],
		["a raw quoted path in a block", "module (\n\t`example.com/root`\n)\n"],
		["a line with a trailing comment", "module example.com/root // why\n"],
	])(
		"reads the module name from %s",
		(_, text) => {
			const dir = repoWith({ "go.mod": `${text}\ngo 1.22\n` });
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "manifests")).toEqual([
				"go.mod\tkind=go\tname=example.com/root",
			]);
		},
		TIMEOUT,
	);

	const notOnePath = (n, spec) => `line ${n}: not one module path: ${spec}`;

	it.each([
		[
			"text after the module path",
			"module example.com/root extra\n",
			notOnePath(1, "example.com/root extra"),
		],
		[
			"text after a quoted module path",
			'module "example.com/root" extra\n',
			notOnePath(1, '"example.com/root" extra'),
		],
		[
			"an unclosed quote",
			'module "example.com/root\n',
			notOnePath(1, '"example.com/root'),
		],
		[
			"a block opened after the path",
			"module example.com/root (\n)\n",
			notOnePath(1, "example.com/root ("),
		],
		["no path", "module\n", notOnePath(1, "(none)")],
		[
			"text after the path in a block",
			"module (\n\texample.com/root extra\n)\n",
			notOnePath(2, "example.com/root extra"),
		],
		["an empty module block", "module (\n)\n", "no module line"],
		[
			"a module block left open",
			"module (\n\texample.com/root\n",
			"line 1: unterminated module block",
		],
		[
			"a repeated module line",
			"module example.com/root\n\nmodule example.com/root\n",
			"line 3: module is declared twice",
		],
		[
			"a module line after a block",
			"module (\n\texample.com/a\n)\nmodule example.com/b\n",
			"line 4: module is declared twice",
		],
		[
			"two paths in a module block",
			"module (\n\texample.com/a\n\texample.com/b\n)\n",
			"line 3: module is declared twice",
		],
	])(
		"a module declaration with %s is broken",
		(_, text, reason) => {
			const dir = repoWith({ "go.mod": text });
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				`broken\tgo.mod\t${reason}`,
			]);
		},
		TIMEOUT,
	);

	it.each([
		[
			"an empty one-line require block",
			"require ()\n",
			"line 3: empty require block",
		],
		[
			"merge conflict markers",
			"<<<<<<< HEAD\nrequire a.com/x v1.0.0\n=======\nrequire a.com/x v1.1.0\n>>>>>>> other\n",
			"line 3: merge conflict marker",
		],
		[
			"a require path that is not a module path",
			"require ../local v1.0.0\n",
			"line 3: not a module path and version: ../local v1.0.0",
		],
		[
			"a require line with no version",
			"require (\n\tgithub.com/a/b\n)\n",
			"line 4: not a module path and version: github.com/a/b",
		],
		[
			"an unknown directive",
			"requires a.com/x v1.0.0\n",
			"line 3: unknown directive requires",
		],
	])(
		"%s is broken",
		(_, tail, reason) => {
			const dir = repoWith({ "go.mod": `${head}${tail}` });
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				`broken\tgo.mod\t${reason}`,
			]);
		},
		TIMEOUT,
	);
});

describe("recon: valid but unusual manifests are read, not called broken", () => {
	it(
		"TOML keys named like object members, and quotes that end a multi-line string",
		() => {
			const dir = repoWith({
				"Cargo.toml":
					'[package]\nname = "c"\ndescription = """say "hi""""\n\n[dependencies]\nconstructor = "1"\n\n[dependencies.toString]\nversion = "1"\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "dependencies")).toEqual([
				"Cargo.toml\tdependencies\tconstructor, toString",
			]);
		},
		TIMEOUT,
	);

	it(
		"a byte order mark, a quoted packages key and an empty go.mod block",
		() => {
			const dir = repoWith({
				"go.mod":
					"module example.com/x\n\nrequire (\n)\n\nrequire(\n\ta.com/y v1.0.0\n)\n",
				"package.json": `\uFEFF${pkg({ name: "root" })}`,
				constructor: "a file named like an object member\n",
				"packages/a/package.json": pkg({ name: "a" }),
				"pnpm-workspace.yaml": '"packages":\n  - packages/*\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "workspaces")).toEqual([
				"packages/a\tname=a\tvia=pnpm-workspace.yaml",
			]);
			expect(block(res.stdout, "dependencies")).toEqual([
				"go.mod\trequire\ta.com/y",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: a manifest entry it cannot use is broken, never dropped", () => {
	it.each([
		["a key defined twice", 'a = "1"\na = "2"\n', "line 2: a is defined twice"],
		[
			"an unknown string escape",
			'a = "C:\\dir"\n',
			"line 1: invalid escape in a string",
		],
		[
			"a dependency that is not a string",
			'[project]\ndependencies = ["a", 1]\n',
			"project.dependencies holds an entry that is not a string",
		],
		[
			"a requirement with no package name",
			'[project]\ndependencies = [">=1"]\n',
			"project.dependencies holds an entry with no package name: >=1",
		],
	])(
		"%s",
		(_, text, reason) => {
			const dir = repoWith({ "pyproject.toml": text });
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(block(res.stdout, "diagnostics")).toEqual([
				`broken\tpyproject.toml\t${reason}`,
			]);
		},
		TIMEOUT,
	);
});

describe("recon: what it does not read is named in a note", () => {
	const unread = (pattern, path) =>
		`workspace pattern not read: ${pattern} in ${path} (braces, brackets and extglobs are not supported)`;

	it(
		"workspace patterns with braces, brackets or extglobs, next to the members it reads",
		() => {
			const dir = repoWith({
				"package.json": pkg({
					workspaces: ["libs/*", "packages/{a,b}", "+(x|y)/*"],
				}),
				"libs/one/package.json": pkg({ name: "one" }),
				"packages/a/package.json": pkg({ name: "a" }),
				"rust/Cargo.toml": '[workspace]\nmembers = ["crates/[ab]*"]\n',
			});
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(headers(res.stdout, "note")).toEqual([
				unread("packages/{a,b}", "package.json"),
				unread("+(x|y)/*", "package.json"),
				unread("crates/[ab]*", "rust/Cargo.toml"),
			]);
			expect(block(res.stdout, "workspaces")).toEqual([
				"libs/one\tname=one\tvia=package.json",
			]);
		},
		TIMEOUT,
	);

	it(
		"a pnpm flow list splits only on commas outside quotes",
		() => {
			const dir = repoWith({
				"pnpm-workspace.yaml":
					"packages: ['{apps,libs}/*', \"packages/*\", tools/*]\n",
				"packages/a/package.json": pkg({ name: "a" }),
				"tools/t/package.json": pkg({ name: "t" }),
			});
			const res = recon(dir, ".");
			expect(headers(res.stdout, "note")).toEqual([
				unread("{apps,libs}/*", "pnpm-workspace.yaml"),
			]);
			expect(block(res.stdout, "workspaces")).toEqual([
				"packages/a\tname=a\tvia=pnpm-workspace.yaml",
				"tools/t\tname=t\tvia=pnpm-workspace.yaml",
			]);
		},
		TIMEOUT,
	);

	it(
		"dynamic pyproject dependencies, while uv and pdm dev dependencies are read",
		() => {
			const dir = repoWith({
				"pyproject.toml":
					'[project]\nname = "p"\ndynamic = ["version", "dependencies", "optional-dependencies"]\n\n[tool.uv]\ndev-dependencies = ["pytest>=8"]\n\n[tool.pdm.dev-dependencies]\nlint = ["ruff", "-e file:///x/sub#egg=sub"]\n',
				"other/pyproject.toml":
					'[project]\nname = "o"\ndynamic = ["version"]\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(headers(res.stdout, "note")).toEqual([
				"dynamic dependencies not read: dependencies, optional-dependencies in pyproject.toml",
			]);
			expect(block(res.stdout, "dependencies")).toEqual([
				"pyproject.toml\ttool.uv.dev-dependencies\tpytest",
				"pyproject.toml\ttool.pdm.dev-dependencies.lint\truff, sub",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: more manifest shapes", () => {
	it(
		"a manifest that cannot be opened is broken, never missing",
		() => {
			const dir = repoWith({
				"package.json": pkg({ name: "root" }),
				"lib/package.json": pkg({ name: "lib" }),
			});
			rmSync(join(dir, "lib", "package.json"));
			mkdirSync(join(dir, "lib", "package.json"));
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: lib/package.json: unreadable (EISDIR)\n",
			);
			expect(block(res.stdout, "manifests")).toEqual([
				"package.json\tkind=npm\tname=root",
			]);
		},
		TIMEOUT,
	);

	it(
		"valid TOML dates, floats, CRLF line ends and literal multi-line strings",
		() => {
			const toml = [
				"[package]",
				'name = "c" # the name',
				"day = 1979-05-27",
				"at = 1979-05-27T07:32:00.999-07:00",
				"spaced = 1979-05-27 07:32:00Z",
				"time = 07:32:00",
				"floats = [3.14, -0.01, 6.02e23, 9_000.5, +inf, nan]",
				"text = '''",
				"[not.a.table]",
				"C:\\raw \"quoted\" 'text' # kept'''",
				"",
				"[dependencies]",
				'serde = "1"',
			].join("\r\n");
			const dir = repoWith({ "Cargo.toml": toml });
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "manifests")).toEqual([
				"Cargo.toml\tkind=cargo\tname=c",
			]);
			expect(block(res.stdout, "dependencies")).toEqual([
				"Cargo.toml\tdependencies\tserde",
			]);
		},
		TIMEOUT,
	);

	it(
		"valid go.mod single-line replace, retract and exclude directives",
		() => {
			const dir = repoWith({
				"go.mod":
					"module example.com/x\n\ngo 1.22\n\nrequire a.com/y v1.0.0\nreplace a.com/y => ../y\nreplace a.com/z v1.2.0 => b.com/z v1.2.1\nexclude a.com/y v0.9.0\nretract v0.1.0 // published by mistake\nretract [v0.2.0, v0.3.0]\n",
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "dependencies")).toEqual([
				"go.mod\trequire\ta.com/y",
			]);
		},
		TIMEOUT,
	);

	it(
		"lists workspace members in the order of the folder rows",
		() => {
			const dir = repoWith({
				"package.json": pkg({ workspaces: ["a", "a/c", "a-b"] }),
				"a/package.json": pkg({ name: "a" }),
				"a/c/package.json": pkg({ name: "c" }),
				"a-b/package.json": pkg({ name: "b" }),
			});
			const { stdout } = recon(dir, ".");
			const members = block(stdout, "workspaces").map((r) => r.split("\t")[0]);
			const folders = block(stdout, "folders").map((r) => r.split("/\t")[0]);
			expect(members).toEqual(["a-b", "a", "a/c"]);
			expect(folders.slice(1)).toEqual(members);
		},
		TIMEOUT,
	);

	it(
		"caps the config-files block at 300 rows with a note",
		() => {
			const files = {};
			for (let i = 0; i < 301; i += 1)
				files[`c${String(i).padStart(3, "0")}/tsconfig.json`] = "{}\n";
			const dir = repoWith(files);
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(headers(res.stdout, "note")).toEqual([
				"config-files: showing 300 of 301 rows",
			]);
			expect(block(res.stdout, "config-files")).toHaveLength(300);
		},
		TIMEOUT,
	);

	it(
		"a folder named package.json is a folder, not a manifest",
		() => {
			const dir = repoWith({
				"package.json": pkg({ name: "root" }),
				"lib/package.json/index.ts": "x\n",
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "manifests")).toEqual([
				"package.json\tkind=npm\tname=root",
			]);
			expect(block(res.stdout, "folders")).toContain(
				"lib/package.json/\ttotal=1\tdirect=1",
			);
		},
		TIMEOUT,
	);

	it(
		"a uv workspace lists its members",
		() => {
			const dir = repoWith({
				"pyproject.toml":
					'[project]\nname = "root"\n\n[tool.uv.workspace]\nmembers = ["libs/*"]\n',
				"libs/a/pyproject.toml": '[project]\nname = "a"\n',
				"libs/b/pyproject.toml": '[tool.poetry]\nname = "b"\n',
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "workspaces")).toEqual([
				"libs/a\tname=a\tvia=pyproject.toml",
				"libs/b\tname=b\tvia=pyproject.toml",
			]);
		},
		TIMEOUT,
	);

	it(
		"a yarn object-form workspaces field lists its packages",
		() => {
			const dir = repoWith({
				"package.json": pkg({
					name: "mono",
					workspaces: { packages: ["packages/*"], nohoist: ["**/x"] },
				}),
				"packages/a/package.json": pkg({ name: "a" }),
			});
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(block(res.stdout, "workspaces")).toEqual([
				"packages/a\tname=a\tvia=package.json",
			]);
		},
		TIMEOUT,
	);
});
