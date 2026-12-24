// doctor-tools.test.mjs — `odin doctor`'s informational optional-tools tier. Each tool is
// only looked up (PATH, or the repository's node_modules/.bin for the project linters):
// without --tools nothing is run and no version is read. With --tools a present tool's
// version is probed (`--version`, a project linter's package.json, never agy) and an
// absent one gets an install hint for the injected platform; no install is ever run.
// The tier never changes the verdict or the exit code. PATH and the rest of the
// environment are injected, so what is installed on this machine never shows.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema, toEnvelope } from "../src/contract.ts";
import { doctorCommand, runDoctor } from "../src/doctor.ts";
import { toolLines, toolsLine, toolsOf } from "../src/doctor-tools.ts";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	ZOO_TIMEOUT,
	zooFolder,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupZoo();
});

const ON_PATH = [
	"rg",
	"gh",
	"jscpd",
	"ast-grep",
	"osv-scanner",
	"likec4",
	"agy",
];
const LINTERS = ["biome", "eslint", "depcruise", "knip", "stryker"];
const WIN = process.platform === "win32";

/** A command file named `name` in `dir` the way this OS finds one: `name.cmd` on
    Windows, an executable `name` elsewhere. Running it writes `marker`. */
const fakeCommand = (dir, name, marker) => {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, WIN ? `${name}.cmd` : name);
	writeFileSync(
		file,
		WIN ? `@echo ran> "${marker}"\r\n` : `#!/bin/sh\necho ran > '${marker}'\n`,
	);
	if (!WIN) chmodSync(file, 0o755);
	return file;
};

/** An environment that finds commands only in `dir` (no agy in LOCALAPPDATA either). */
const envWith = (dir) => ({
	PATH: dir,
	PATHEXT: ".COM;.EXE;.BAT;.CMD",
	LOCALAPPDATA: zooFolder("odin-tools-local-"),
});

/** A repository whose every check is ok (vitest linked at the root, longpaths on), its one
    test file at `test`. */
const healthyRepo = (test = "tests/a.test.mjs") => {
	const repo = zooRepo(undefined, { longpaths: true });
	repo.put("package.json", '{ "name": "app", "type": "module" }\n');
	repo.put(test, "");
	linkVitest(repo);
	repo.commit("base");
	return repo;
};

/** Every optional tool on a PATH folder and every linter in `root`'s node_modules/.bin;
    the marker file any of them writes when run. */
const everyTool = (root) => {
	const bin = zooFolder("odin-tools-path-");
	const marker = join(zooFolder("odin-tools-marker-"), "ran.txt");
	for (const name of ON_PATH) fakeCommand(bin, name, marker);
	for (const name of LINTERS)
		fakeCommand(join(root, "node_modules", ".bin"), name, marker);
	return { env: envWith(bin), marker };
};

describe("doctor tools: the list", () => {
	it("is fixed and in order, every tool absent on an empty PATH", () => {
		const tools = toolsOf(zooFolder(), envWith(""));
		expect(tools).toEqual(
			[...ON_PATH, ...LINTERS].map((name) => ({ name, present: false })),
		);
		expect(toolsLine(tools)).toBe(
			`info    tools: present none; absent ${[...ON_PATH, ...LINTERS].join(", ")}`,
		);
	});

	it("names where each present tool is, in the same order", () => {
		const root = zooFolder();
		const { env } = everyTool(root);
		const tools = toolsOf(root, env);
		expect(tools.map((t) => t.name)).toEqual([...ON_PATH, ...LINTERS]);
		for (const tool of tools) {
			expect(tool.present, tool.name).toBe(true);
			expect(existsSync(tool.path), tool.name).toBe(true);
		}
		expect(tools.find((t) => t.name === "biome").path).toContain(
			join(root, "node_modules", ".bin"),
		);
		expect(toolsLine(tools)).toBe(
			`info    tools: present ${[...ON_PATH, ...LINTERS].join(", ")}; absent none`,
		);
	});

	it("reads a linter only from the repository's node_modules/.bin, never PATH", () => {
		const bin = zooFolder("odin-tools-path-");
		fakeCommand(bin, "biome", join(bin, "ran.txt"));
		fakeCommand(bin, "rg", join(bin, "ran.txt"));
		const tools = toolsOf(zooFolder(), envWith(bin));
		expect(tools.find((t) => t.name === "biome").present).toBe(false);
		expect(tools.find((t) => t.name === "rg").present).toBe(true);
	});

	it("splits present and absent in list order", () => {
		const tools = [
			{ name: "rg", present: true, path: "/x/rg" },
			{ name: "gh", present: false },
			{ name: "knip", present: true, path: "/r/knip" },
		];
		expect(toolsLine(tools)).toBe("info    tools: present rg, knip; absent gh");
	});
});

describe("doctor tools: a project linter in a subfolder", () => {
	/** A repository whose `folders` each hold a package.json and the linter `name`. */
	const repoWithLinter = (name, folders) => {
		const repo = zooRepo(undefined, { longpaths: true });
		repo.put(".gitignore", "node_modules/\n");
		const marker = join(zooFolder("odin-tools-marker-"), "ran.txt");
		for (const folder of folders) {
			repo.put(`${folder}/package.json`, "{}\n");
			const modules = join(repo.dir, ...folder.split("/"), "node_modules");
			fakeCommand(join(modules, ".bin"), name, marker);
			mkdirSync(join(modules, name), { recursive: true });
			writeFileSync(join(modules, name, "package.json"), '{"version":"9.1.0"}');
		}
		repo.commit("base");
		return { repo, marker };
	};
	const doctorOf = (repo, tools) =>
		runDoctor({ cwd: repo.dir, env: envWith(""), tools }).data;

	it("is present, and doctor says in which folder", () => {
		const { repo, marker } = repoWithLinter("eslint", ["web"]);
		const data = doctorOf(repo, probe("linux"));
		expect(data.tools.find((t) => t.name === "eslint")).toEqual({
			name: "eslint",
			present: true,
			path: expect.stringContaining(
				join(repo.dir, "web", "node_modules", ".bin"),
			),
			folder: "web",
			version: "9.1.0",
		});
		expect(data.lines).toContain("info    eslint: 9.1.0 (in web)");
		expect(data.lines).toContainEqual(
			expect.stringMatching(
				/^info {4}tools: present eslint \(in web\); absent/,
			),
		);
		expect(existsSync(marker), "eslint was run").toBe(false);
	});

	it("the root's own comes first, then the first folder by depth and name", () => {
		const { repo } = repoWithLinter("eslint", ["a/deep", "web", "api"]);
		const found = () => doctorOf(repo).tools.find((t) => t.name === "eslint");
		expect(found().folder).toBe("api");
		fakeCommand(join(repo.dir, "node_modules", ".bin"), "eslint", "unused");
		expect(found()).not.toHaveProperty("folder");
	});

	it("one inside a fixture or an installed package is not the project's", () => {
		const { repo } = repoWithLinter("eslint", ["tests/fixtures/app"]);
		const nested = join(repo.dir, "vendor", "node_modules", "pkg");
		fakeCommand(join(nested, "node_modules", ".bin"), "eslint", "unused");
		writeFileSync(join(nested, "package.json"), "{}\n");
		repo.git("add", "-f", "vendor");
		const found = doctorOf(repo).tools.find((t) => t.name === "eslint");
		expect(found).toEqual({ name: "eslint", present: false });
	});

	it("beside a runner that was found, with no package.json git knows of", () => {
		const { repo } = repoWithLinter("stryker", ["web"]);
		repo.put(".gitignore", "node_modules/\nweb/package.json\n");
		repo.git("rm", "-q", "--cached", "web/package.json");
		repo.put(
			".odin/config.json",
			JSON.stringify({
				version: 1,
				runners: [{ match: "web/**", runner: "vitest", root: "web" }],
			}),
		);
		const found = doctorOf(repo).tools.find((t) => t.name === "stryker");
		expect(found.folder).toBe("web");
	});
});

/** A command file named `name` in `dir` whose body is `win` on Windows and `sh` (after
    a `#!/bin/sh` line) elsewhere. */
const scriptCommand = (dir, name, { win, sh }) => {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, WIN ? `${name}.cmd` : name);
	writeFileSync(file, WIN ? `@echo off\r\n${win}\r\n` : `#!/bin/sh\n${sh}\n`);
	if (!WIN) chmodSync(file, 0o755);
	return file;
};

/** A tool that prints `version` and writes the arguments it got to `argsFile`. */
const versionTool = (dir, name, version, argsFile) =>
	scriptCommand(dir, name, {
		win: `echo %*> "${argsFile}"\r\necho ${version}\r\necho second line`,
		sh: `echo "$@" > '${argsFile}'\necho '${version}'\necho second line`,
	});

const NODE = process.execPath;

/** Every installer an install hint names, faked on `dir`: running one writes `marker`. */
const INSTALLERS = ["winget", "brew", "npm", "apt", "apt-get", "sudo", "go"];

const probe = (platform, timeoutMs) =>
	timeoutMs === undefined ? { platform } : { platform, timeoutMs };

describe("doctor tools: --tools probes versions", () => {
	it("a present tool gains the first line of its --version output; gh gets only --version", () => {
		const bin = zooFolder("odin-tools-path-");
		const args = join(zooFolder("odin-tools-marker-"), "gh-args.txt");
		versionTool(bin, "gh", "gh version 2.83.0 (2026-11-01)", args);
		const tools = toolsOf(zooFolder(), envWith(bin), probe(process.platform));
		const gh = tools.find((t) => t.name === "gh");
		expect(gh).toMatchObject({
			present: true,
			version: "gh version 2.83.0 (2026-11-01)",
		});
		// A .cmd shim's %* keeps the quotes spawnToolSync puts around each argument.
		expect(readFileSync(args, "utf-8").trim().replaceAll('"', "")).toBe(
			"--version",
		);
	});

	it("a present tool that fails gives version unknown with the exit code", () => {
		const bin = zooFolder("odin-tools-path-");
		scriptCommand(bin, "rg", {
			win: "echo boom 1>&2\r\nexit /b 3",
			sh: "echo boom >&2\nexit 3",
		});
		const tools = toolsOf(zooFolder(), envWith(bin), probe(process.platform));
		expect(tools.find((t) => t.name === "rg").version).toBe("unknown (exit 3)");
	});

	it(
		"a present tool that never answers gives version unknown after the timeout",
		() => {
			const bin = zooFolder("odin-tools-path-");
			const sleep = `"${NODE}" -e "setTimeout(() => {}, 30000)"`;
			scriptCommand(bin, "jscpd", { win: sleep, sh: `exec ${sleep}` });
			const started = Date.now();
			const tools = toolsOf(
				zooFolder(),
				envWith(bin),
				probe(process.platform, 1000),
			);
			expect(tools.find((t) => t.name === "jscpd").version).toBe(
				"unknown (timed out after 1000 ms)",
			);
			expect(Date.now() - started).toBeLessThan(25_000);
		},
		ZOO_TIMEOUT,
	);

	it("agy is never run: present, its version is not probed", () => {
		const bin = zooFolder("odin-tools-path-");
		const marker = join(zooFolder("odin-tools-marker-"), "agy-ran.txt");
		fakeCommand(bin, "agy", marker);
		const tools = toolsOf(zooFolder(), envWith(bin), probe(process.platform));
		expect(tools.find((t) => t.name === "agy")).toMatchObject({
			present: true,
			version: "not probed",
		});
		expect(existsSync(marker)).toBe(false);
	});

	it("a project linter's version is read from its package.json, never by running it", () => {
		const root = zooFolder();
		const marker = join(zooFolder("odin-tools-marker-"), "biome-ran.txt");
		fakeCommand(join(root, "node_modules", ".bin"), "biome", marker);
		fakeCommand(join(root, "node_modules", ".bin"), "knip", marker);
		const pkg = join(root, "node_modules", "@biomejs", "biome");
		mkdirSync(pkg, { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{ "version": "2.3.1" }');
		const tools = toolsOf(root, envWith(""), probe(process.platform));
		expect(tools.find((t) => t.name === "biome").version).toBe("2.3.1");
		expect(tools.find((t) => t.name === "knip").version).toBe(
			"unknown (no node_modules/knip/package.json version)",
		);
		expect(existsSync(marker)).toBe(false);
	});

	it("adds one info line per tool after the tools line", () => {
		const tools = [
			{ name: "rg", present: true, path: "/x/rg", version: "ripgrep 14.1.1" },
			{ name: "gh", present: false, install: "brew install gh" },
		];
		expect(toolLines(tools)).toEqual([
			"info    rg: ripgrep 14.1.1",
			"info    gh: absent; install: brew install gh",
		]);
	});
});

describe("doctor tools: --tools install hints", () => {
	const absent = (platform) =>
		Object.fromEntries(
			toolsOf(zooFolder(), envWith(""), probe(platform)).map((t) => [
				t.name,
				t.install,
			]),
		);

	it.each([
		["win32", "winget install BurntSushi.ripgrep.MSVC"],
		["darwin", "brew install ripgrep"],
		["linux", "sudo apt-get install ripgrep"],
		["freebsd", "https://github.com/BurntSushi/ripgrep#installation"],
	])("on %s, an absent rg gains %s", (platform, hint) => {
		expect(absent(platform).rg).toBe(hint);
	});

	it.each(["win32", "darwin", "linux", "freebsd"])(
		"on %s, every absent tool gains an install hint",
		(platform) => {
			const hints = absent(platform);
			expect(Object.keys(hints)).toEqual([...ON_PATH, ...LINTERS]);
			for (const [name, hint] of Object.entries(hints))
				expect(hint, name).toMatch(/\S/);
		},
	);

	it("a tool with no clean OS command gets its install page", () => {
		expect(absent("linux").gh).toBe(
			"https://github.com/cli/cli/blob/trunk/docs/install_linux.md",
		);
		expect(absent("win32").agy).toBe(
			"https://antigravity.google/docs/install?tab=cli",
		);
	});

	it("npm tools use npm i -g; project linters a dev dependency", () => {
		expect(absent("win32").jscpd).toBe("npm install -g jscpd");
		expect(absent("darwin").likec4).toBe("npm install --global likec4");
		expect(absent("linux").depcruise).toBe(
			"npm install --save-dev dependency-cruiser",
		);
	});

	it(
		"no install command is ever run, on any platform, through toolsOf or doctor",
		() => {
			const bin = zooFolder("odin-tools-path-");
			const marker = join(zooFolder("odin-tools-marker-"), "installed.txt");
			for (const name of INSTALLERS) fakeCommand(bin, name, marker);
			const repo = healthyRepo();
			for (const platform of ["win32", "darwin", "linux", "freebsd"]) {
				const tools = toolsOf(repo.dir, envWith(bin), probe(platform));
				expect(tools.every((t) => t.present || t.install)).toBe(true);
				runDoctor({ cwd: repo.dir, env: envWith(bin), tools: probe(platform) });
			}
			expect(existsSync(marker), "an installer was run").toBe(false);
		},
		ZOO_TIMEOUT,
	);

	it("without --tools: no version, no install, the lines unchanged", () => {
		const tools = toolsOf(zooFolder(), envWith(""));
		for (const tool of tools) {
			expect(tool).not.toHaveProperty("version");
			expect(tool).not.toHaveProperty("install");
		}
	});
});

describe("doctor tools: never the verdict", () => {
	it(
		"--tools keeps the verdict, exit code and checks, adds a line per tool and validates",
		() => {
			const repo = healthyRepo();
			const plain = toEnvelope(
				doctorCommand,
				runDoctor({ cwd: repo.dir, env: envWith("") }),
			);
			const probed = toEnvelope(
				doctorCommand,
				runDoctor({
					cwd: repo.dir,
					env: envWith(""),
					tools: probe("linux"),
				}),
			);
			expect(probed.exitCode).toBe(plain.exitCode);
			expect(probed.envelope.verdict).toBe(plain.envelope.verdict);
			expect(probed.envelope.data.checks).toEqual(plain.envelope.data.checks);
			// Both end with the same NEXT line; the tool lines come just before it.
			const card = plain.envelope.data.lines.slice(0, -1);
			const extra = probed.envelope.data.lines.slice(card.length, -1);
			expect(probed.envelope.data.lines.slice(0, card.length)).toEqual(card);
			expect(probed.envelope.data.lines.at(-1)).toBe(
				plain.envelope.data.lines.at(-1),
			);
			expect(extra).toHaveLength(ON_PATH.length + LINTERS.length);
			expect(extra[0]).toBe(
				"info    rg: absent; install: sudo apt-get install ripgrep",
			);
			expect(validate(probed.envelope, envelopeSchema(doctorCommand))).toEqual(
				[],
			);
		},
		ZOO_TIMEOUT,
	);

	it(
		"odin doctor --tools parses; a stray argument is still a usage error",
		() => {
			const repo = healthyRepo();
			// Nothing on this machine is found, so nothing real is run.
			vi.stubEnv("PATH", zooFolder("odin-tools-path-"));
			vi.stubEnv("LOCALAPPDATA", zooFolder("odin-tools-local-"));
			const ok = runCli(["doctor", "--tools"], { cwd: repo.dir });
			const envelope = JSON.parse(ok.text);
			expect(envelope.status).toBe("ok");
			expect(
				envelope.data.tools.every((t) => "version" in t || "install" in t),
			).toBe(true);
			const bad = runCli(["doctor", "--tools", "x"], { cwd: repo.dir });
			expect(bad.exitCode).toBe(2);
		},
		ZOO_TIMEOUT,
	);

	it(
		"an empty PATH and every tool present give the same verdict, exit code and checks",
		() => {
			// A JS/TS test of the project itself needs ast-grep (doctor-ast-grep.test.ts).
			const repo = healthyRepo("tests/fixtures/a.test.mjs");
			const none = toEnvelope(
				doctorCommand,
				runDoctor({ cwd: repo.dir, env: envWith("") }),
			);
			const { env, marker } = everyTool(repo.dir);
			const all = toEnvelope(doctorCommand, runDoctor({ cwd: repo.dir, env }));
			expect(all.exitCode).toBe(none.exitCode);
			expect(all.envelope.verdict).toBe(none.envelope.verdict);
			expect(all.envelope.summary).toBe(none.envelope.summary);
			expect(all.envelope.data.checks).toEqual(none.envelope.data.checks);
			expect(none.envelope.data.tools.every((t) => !t.present)).toBe(true);
			expect(all.envelope.data.tools.every((t) => t.present)).toBe(true);
			expect(all.envelope.data.lines.at(-2)).toMatch(
				/^info {4}tools: present rg, gh, /,
			);
			expect(none.envelope.data.lines.at(-2)).toMatch(
				/^info {4}tools: present none; absent rg, gh, /,
			);
			for (const { envelope } of [none, all])
				expect(validate(envelope, envelopeSchema(doctorCommand))).toEqual([]);
			expect(existsSync(marker), "no tool was run").toBe(false);
		},
		ZOO_TIMEOUT,
	);

	it("gh is only looked up, never run", () => {
		const bin = zooFolder("odin-tools-path-");
		const marker = join(zooFolder("odin-tools-marker-"), "gh-ran.txt");
		fakeCommand(bin, "gh", marker);
		const tools = toolsOf(zooFolder(), envWith(bin));
		expect(tools.find((t) => t.name === "gh").present).toBe(true);
		expect(existsSync(marker)).toBe(false);
	});
});
