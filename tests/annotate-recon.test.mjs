// tests/annotate-recon.test.mjs: annotate's deterministic recon helper. It counts the
// files git sees under a target folder (exact, .gitignore-aware) and reads the
// manifests there, so the skill never asks an agent to estimate counts or guess
// frameworks. Every broken case (no repository, a manifest that does not parse) is a
// distinct diagnostic and a non-zero exit, never an empty answer.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "skills", "annotate", "_helpers", "recon.mjs");
const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-recon-"));
	dirs.push(dir);
	return dir;
};

const put = (root, rel, text = "x\n") => {
	const file = join(root, ...rel.split("/"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A committed repository holding `files` (path -> text). */
const repoWith = (files) => {
	const dir = initRepo(join(tempDir(), "repo"));
	for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "fixture");
	return dir;
};

const reconWith = (extra, cwd, ...args) =>
	spawnSync(process.execPath, [HELPER, ...args], {
		cwd,
		encoding: "utf-8",
		// A temp folder must never be read as inside some enclosing repository.
		env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(cwd), ...extra },
	});
const recon = (cwd, ...args) => reconWith({}, cwd, ...args);

/** The rows of a `---<label>---` block. */
const block = (stdout, label) => {
	const lines = stdout.replace(/\r\n/g, "\n").split("\n");
	const start = lines.indexOf(`---${label}---`);
	if (start < 0) return [];
	const rows = [];
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith("---")) break;
		if (line.trim()) rows.push(line);
	}
	return rows;
};

const header = (stdout, key) =>
	stdout
		.split("\n")
		.find((line) => line.startsWith(`${key}:`))
		?.slice(key.length + 1)
		.trim();

const many = (folder, count) =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`${folder}/f${i}.ts`,
			`export const v${i} = ${i};\n`,
		]),
	);

describe("recon: folder counts", () => {
	it(
		"counts a folder with 150+ tracked files exactly, with recursive totals",
		() => {
			const dir = repoWith({ ...many("src/big", 163), "src/top.ts": "x\n" });
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "status")).toBe("ok");
			expect(header(res.stdout, "files")).toBe("165");
			const folders = block(res.stdout, "folders");
			expect(folders).toContain("./\ttotal=165\tdirect=1");
			expect(folders).toContain("src/\ttotal=164\tdirect=1");
			expect(folders).toContain("src/big/\ttotal=163\tdirect=163");
		},
		TIMEOUT,
	);

	it(
		"lists each folder right before its subfolders",
		() => {
			const dir = repoWith({ "a-b/x.ts": "x\n", "a/c/z.ts": "x\n" });
			const res = recon(dir, ".");
			expect(block(res.stdout, "folders").map((r) => r.split("\t")[0])).toEqual(
				["./", "a-b/", "a/", "a/c/"],
			);
		},
		TIMEOUT,
	);

	it(
		"leaves an ignored folder out, even when it holds files",
		() => {
			const dir = repoWith({
				".gitignore": "dist/\n",
				"src/a.ts": "x\n",
			});
			put(dir, "dist/bundle.js");
			put(dir, "dist/deep/chunk.js");
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			const folders = block(res.stdout, "folders");
			expect(folders.filter((row) => row.startsWith("dist/"))).toEqual([]);
			expect(folders).toContain("src/\ttotal=1\tdirect=1");
		},
		TIMEOUT,
	);

	it(
		"counts a new file git does not ignore and drops a tracked file deleted from disk",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n", "src/gone.ts": "x\n" });
			put(dir, "src/new.ts");
			rmSync(join(dir, "src", "gone.ts"));
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "untracked")).toBe("1");
			expect(block(res.stdout, "folders")).toContain("src/\ttotal=2\tdirect=2");
		},
		TIMEOUT,
	);

	it(
		"scopes the rows to a subfolder target, named from the repository root",
		() => {
			const dir = repoWith({ ...many("pkg/app/src", 12), "other/b.ts": "x\n" });
			const res = recon(dir, "pkg/app");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "target")).toBe("pkg/app");
			const folders = block(res.stdout, "folders");
			expect(folders).toEqual([
				"pkg/app/\ttotal=12\tdirect=0",
				"pkg/app/src/\ttotal=12\tdirect=12",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: a target it cannot count is broken, never estimated", () => {
	it(
		"outside a git repository: a distinct diagnostic, exit 1, no folder rows",
		() => {
			const dir = tempDir();
			put(dir, "src/a.ts");
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: not a git repository: .\n");
			expect(header(res.stdout, "status")).toBe("broken");
			expect(header(res.stdout, "files")).toBeUndefined();
			expect(block(res.stdout, "folders")).toEqual([]);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\ttarget\tnot a git repository: .",
			]);
		},
		TIMEOUT,
	);

	it(
		"git that cannot run is its own diagnostic, not an empty repository",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = reconWith({ PATH: "", Path: "" }, dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: git is not installed or not on PATH\n",
			);
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a missing target is its own diagnostic, not an empty count",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = recon(dir, "nope");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: target not found: nope\n");
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"more than one target, or a flag, is a usage error (exit 2)",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			for (const args of [["src", "other"], ["--json"]]) {
				const res = recon(dir, ...args);
				expect(res.status).toBe(2);
				expect(res.stderr).toMatch(/^recon: usage: /);
				expect(res.stdout).toBe("");
			}
		},
		TIMEOUT,
	);
});

const pkg = (fields) => `${JSON.stringify(fields, null, 2)}\n`;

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
				"broken\tCargo.toml\tline 3 is not a TOML table or key = value",
				"broken\tgo/go.mod\tno module line",
				"broken\tpy/pyproject.toml\tunterminated array from line 2",
				"broken\tws/pnpm-workspace.yaml\tpackages: is not a list",
			]);
			expect(block(res.stdout, "manifests")).toEqual([]);
		},
		TIMEOUT,
	);
});
