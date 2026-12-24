// tests/init-tools.test.mjs: the optional tools `odin init` lists in `data.tools`: only those
// that would help this repository and are not there, at most five, the most useful first,
// each with what it adds and its install command. The commands are doctor's own
// (doctor-tools.ts); a package of the project is added with the project's package manager.
// Init lists them in the dry run and after the write, and never runs an install.
//
// PATH is injected, so what is installed on this machine never shows.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { toolsOf } from "../src/doctor-tools.ts";
import { listFiles } from "../src/git.ts";
import { helpfulTools } from "../src/init-tools.ts";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupZoo();
});

const WIN = process.platform === "win32";
const NO_CONFIG = parseOdinConfig('{"version":1}');

/** An empty tool named `name` in `dir`, as this OS finds one. */
const fakeTool = (dir, name) => {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, WIN ? `${name}.cmd` : name);
	writeFileSync(file, "");
	if (!WIN) chmodSync(file, 0o755);
};

const repoWith = (files, remote) => {
	const repo = zooRepo();
	repo.put(".gitignore", "node_modules/\n");
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	if (remote) repo.git("remote", "add", "origin", remote);
	repo.commit("base");
	return repo;
};

/** The tools init lists for `repo` with only `present` on PATH. */
const listed = (repo, { present = [], platform = "linux", config } = {}) => {
	const bin = zooFolder("odin-init-tools-path-");
	for (const name of present) fakeTool(bin, name);
	return helpfulTools({
		root: repo.dir,
		paths: listFiles(repo.dir),
		config: config ?? NO_CONFIG,
		env: {
			PATH: bin,
			PATHEXT: ".COM;.EXE;.BAT;.CMD",
			LOCALAPPDATA: zooFolder("odin-init-tools-local-"),
		},
		platform,
	});
};
const names = (tools) => tools.map((tool) => tool.name);

const GITHUB = "https://github.com/someone/app.git";
const JS_APP = {
	"package.json": '{"name":"app"}\n',
	"package-lock.json": "{}\n",
	"src/a.ts": "export const a = 1;\n",
	"src/a.test.ts": "",
};

describe("odin init: the tools that would help", () => {
	it("a JavaScript project on GitHub: at most five, the most useful first", () => {
		const tools = listed(repoWith(JS_APP, GITHUB));
		expect(tools).toEqual([
			{
				name: "gh",
				adds: "opens the pull request for you and reads the project's GitHub issues",
				install: null,
				page: "https://github.com/cli/cli/blob/trunk/docs/install_linux.md",
				folder: null,
			},
			{
				name: "osv-scanner",
				adds: "checks the packages in the lockfiles for known security problems (odin scan --audit)",
				install: null,
				page: "https://google.github.io/osv-scanner/installation/",
				folder: null,
			},
			{
				name: "knip",
				adds: "finds files, exports and packages that nothing uses",
				install: "npm install -D knip typescript @types/node",
				page: "https://knip.dev/overview/getting-started",
				folder: ".",
			},
			{
				name: "depcruise",
				adds: "shows which file imports which, and finds circular imports",
				install: "npm install --save-dev dependency-cruiser",
				page: "https://github.com/sverweij/dependency-cruiser#install-it",
				folder: ".",
			},
			{
				name: "jscpd",
				adds: "finds copied code",
				install: "npm install -g jscpd",
				page: "https://github.com/kucherenko/jscpd#installation",
				folder: null,
			},
		]);
	});

	it("a tool that is there makes room for the next; with all of them there is nothing", () => {
		const repo = repoWith(JS_APP, GITHUB);
		const onPath = ["gh", "osv-scanner", "jscpd"];
		expect(names(listed(repo, { present: onPath }))).toEqual([
			"knip",
			"depcruise",
			"rg",
			"stryker",
		]);
		for (const name of ["knip", "depcruise", "stryker"])
			fakeTool(join(repo.dir, "node_modules", ".bin"), name);
		expect(listed(repo, { present: [...onPath, "rg"] })).toEqual([]);
	});

	it("a tool the package.json names is the project's already, installed or not", () => {
		const repo = repoWith({
			...JS_APP,
			"package.json": '{"devDependencies":{"knip":"6"}}',
			"web/package.json": '{"devDependencies":{"dependency-cruiser":"18"}}',
		});
		const found = names(listed(repo));
		expect(found).not.toContain("knip");
		expect(found).not.toContain("depcruise");
	});

	it("a tool in a subfolder's node_modules is there", () => {
		const repo = repoWith({ ...JS_APP, "web/package.json": "{}" });
		fakeTool(join(repo.dir, "web", "node_modules", ".bin"), "knip");
		expect(names(listed(repo))).not.toContain("knip");
	});

	it("a Python project gets no JavaScript tool, and ast-grep", () => {
		const repo = repoWith({
			"app.py": "x = 1\n",
			"tests/test_app.py": "",
			"uv.lock": "",
		});
		expect(names(listed(repo))).toEqual([
			"ast-grep",
			"osv-scanner",
			"jscpd",
			"rg",
		]);
	});

	it("ast-grep is not called optional where JavaScript tests are", () => {
		expect(names(listed(repoWith(JS_APP)))).not.toContain("ast-grep");
	});

	it("an architecture model asks for likec4, a second-model review for agy", () => {
		const repo = repoWith({ "docs/app.c4": "model {}\n" });
		expect(names(listed(repo))).toEqual(["likec4"]);
		const config = parseOdinConfig(
			'{"version":1,"review":{"cross":{"driver":"auto"}}}',
		);
		expect(listed(repo, { config })[0]).toMatchObject({
			name: "agy",
			install: null,
			page: "https://antigravity.google/docs/install?tab=cli",
		});
	});

	it("gh only for a remote on github.com; nothing for a repository with no code", () => {
		const files = { "README.md": "x\n" };
		expect(listed(repoWith(files))).toEqual([]);
		expect(listed(repoWith(files, "https://example.com/a/b.git"))).toEqual([]);
		for (const remote of [GITHUB, "git@github.com:someone/app.git"])
			expect(names(listed(repoWith(files, remote)))).toEqual(["gh"]);
	});

	it("fixture files alone ask for nothing", () => {
		const repo = repoWith({
			"tests/fixtures/app/package.json": "{}",
			"tests/fixtures/app/a.ts": "",
			"tests/fixtures/app/package-lock.json": "{}",
		});
		expect(listed(repo)).toEqual([]);
	});

	it("the commands for tools on PATH are doctor's, on every platform", () => {
		const repo = repoWith({ ...JS_APP, "docs/app.c4": "" }, GITHUB);
		for (const platform of ["win32", "darwin", "linux", "freebsd"]) {
			const hints = new Map(
				toolsOf(zooFolder(), { PATH: "" }, { platform }).map((tool) => [
					tool.name,
					tool.install,
				]),
			);
			const tools = listed(repo, { platform }).filter((t) => t.folder === null);
			expect(tools.length).toBeGreaterThan(1);
			for (const { name, install, page } of tools)
				expect(install ?? page, `${name} on ${platform}`).toBe(hints.get(name));
		}
	});
});

describe("odin init: a package of the project is added with its package manager", () => {
	const depcruise = (files) =>
		listed(repoWith({ "src/a.ts": "", ...files })).find(
			(tool) => tool.name === "depcruise",
		);

	it.each([
		["pnpm-lock.yaml", "pnpm add -D dependency-cruiser"],
		["yarn.lock", "yarn add -D dependency-cruiser"],
		["bun.lock", "bun add -D dependency-cruiser"],
	])("%s: %s", (lock, install) => {
		expect(depcruise({ "package.json": "{}", [lock]: "" })).toMatchObject({
			install,
			folder: ".",
		});
	});

	it("the root of a pnpm workspace needs -w", () => {
		const files = {
			"package.json": "{}",
			"pnpm-lock.yaml": "",
			"pnpm-workspace.yaml": "packages: [web]\n",
		};
		expect(depcruise(files).install).toBe("pnpm add -w -D dependency-cruiser");
	});

	it("a project only in web/ says so, with the lockfile there or at the root", () => {
		for (const lock of ["web/pnpm-lock.yaml", "pnpm-lock.yaml"])
			expect(depcruise({ "web/package.json": "{}", [lock]: "" })).toMatchObject(
				{ install: "pnpm add -D dependency-cruiser", folder: "web" },
			);
	});

	it("without a package.json, or with one that cannot be read, none is listed", () => {
		expect(depcruise({})).toBeUndefined();
		expect(depcruise({ "package.json": "{ nope" })).toBeUndefined();
	});
});

describe("odin init: data.tools", () => {
	it("is in the dry run and after the write, fits the schema, and installs nothing", () => {
		const repo = repoWith(JS_APP);
		const run = (args) =>
			JSON.parse(runCli(["init", ...args], { cwd: repo.dir }).text);
		const schema = JSON.parse(
			runCli(["init", "--schema"], { cwd: repo.dir }).text,
		);
		for (const args of [[], ["--write"]]) {
			const envelope = run(args);
			expect(validate(envelope, schema)).toEqual([]);
			expect(names(envelope.data.tools)).toContain("knip");
			expect(envelope.verdict).toBe("acceptable");
		}
		expect(existsSync(join(repo.dir, "node_modules"))).toBe(false);
		expect(readdirSync(repo.dir).sort()).toEqual([
			".git",
			".gitignore",
			".odin",
			"package-lock.json",
			"package.json",
			"src",
		]);
	});
});
