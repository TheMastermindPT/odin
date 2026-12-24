// tests/odin-init-onboard.test.mjs: what `odin init` tells the init skill for a short
// first-time tour. `data.first_time` says whether this run creates .odin/config.json;
// `data.start` names where a new user starts (map, review, existing, empty) with
// `data.start_item` the first ready item of an effort map; `data.suite` proposes a
// full-suite command found in the project files, never writing it; `--suite "<words>"`
// writes `suite.command`, only with --write.
//
// Every case runs in a temp git repository with git's global and system config off.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";
import { item, mapOf, mapText } from "./helpers/maps.mjs";

beforeEach(() => {
	const empty = join(zooFolder("odin-init-gitconfig-"), "global.gitconfig");
	writeFileSync(empty, "");
	vi.stubEnv("GIT_CONFIG_GLOBAL", empty);
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
	vi.unstubAllEnvs();
	cleanupZoo();
});

const init = (cwd, args = []) => {
	const { text, exitCode } = runCli(["init", ...args], { cwd });
	return { exitCode, env: JSON.parse(text) };
};

const initSchema = () =>
	JSON.parse(runCli(["init", "--schema"], { cwd: zooFolder() }).text);

/** A repository with `files` (path to text) committed. */
const repoWith = (files = { "README.md": "demo\n" }) => {
	const repo = zooRepo();
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	repo.commit("base");
	return repo;
};

describe("odin init: first_time", () => {
	it("a dry run with no config says a write would be the first", () => {
		const { env } = init(repoWith().dir);
		expect(env.data.first_time).toBe(true);
		expect(validate(env, initSchema())).toEqual([]);
	});

	it("the write that creates the config is the first; a second run is not", () => {
		const repo = repoWith();
		expect(init(repo.dir, ["--write"]).env.data.first_time).toBe(true);
		expect(init(repo.dir, ["--write"]).env.data.first_time).toBe(false);
		expect(init(repo.dir).env.data.first_time).toBe(false);
	});
});

describe("odin init: start", () => {
	it("an effort map: start is map and the start item is the first open item whose dependencies are done", () => {
		const map = mapOf("launch", [
			item("a", { status: "done" }),
			item("b", { depends_on: ["c"] }),
			item("c", { depends_on: ["a"] }),
		]);
		const repo = repoWith({ "docs/maps/launch.md": mapText(map) });
		const { env } = init(repo.dir);
		expect(env.data.start).toBe("map");
		expect(env.data.start_item).toEqual({
			effort: "launch",
			id: "c",
			title: "Item c",
		});
		expect(validate(env, initSchema())).toEqual([]);
	});

	it("an effort map with nothing ready: start is map and the start item is null", () => {
		const map = mapOf("launch", [item("a", { status: "done" })]);
		const repo = repoWith({ "docs/maps/launch.md": mapText(map) });
		const { env } = init(repo.dir);
		expect(env.data.start).toBe("map");
		expect(env.data.start_item).toBeNull();
	});

	it("a changed tracked file: start is review", () => {
		const repo = repoWith({ "src/a.js": "1\n" });
		repo.put("src/a.js", "2\n");
		const { env } = init(repo.dir);
		expect(env.data.start).toBe("review");
		expect(env.data.start_item).toBeNull();
	});

	it("a branch ahead of its upstream: start is review", () => {
		const repo = repoWith({ "src/a.js": "1\n" });
		const remote = zooFolder();
		repo.git("init", "-q", "--bare", remote);
		repo.git("remote", "add", "origin", remote);
		repo.git("push", "-q", "-u", "origin", "main");
		expect(init(repo.dir).env.data.start).toBe("existing");
		repo.put("src/b.js", "1\n");
		repo.commit("ahead");
		expect(init(repo.dir).env.data.start).toBe("review");
	});

	it("a clean tree with tracked code: start is existing", () => {
		const { env } = init(repoWith({ "src/a.js": "1\n" }).dir);
		expect(env.data.start).toBe("existing");
	});

	it("only dotfiles and .odin/ tracked: start is empty", () => {
		const repo = repoWith({
			".gitignore": "node_modules/\n",
			".github/workflows/ci.yml": "on: push\n",
			".odin/config.json": '{"version":1}\n',
		});
		expect(init(repo.dir).env.data.start).toBe("empty");
	});

	it("no commit at all: start is empty", () => {
		const repo = zooRepo();
		expect(init(repo.dir).env.data.start).toBe("empty");
	});

	it("code not yet committed is not an empty project", () => {
		const repo = zooRepo();
		repo.put("src/a.js", "1\n");
		expect(init(repo.dir).env.data.start).not.toBe("empty");
	});

	it("a blocked item is never the start item, though its dependencies are done", () => {
		const map = mapOf("launch", [item("a", { status: "blocked" }), item("b")]);
		const repo = repoWith({ "docs/maps/launch.md": mapText(map) });
		expect(init(repo.dir).env.data.start_item).toEqual({
			effort: "launch",
			id: "b",
			title: "Item b",
		});
	});

	it("a broken map: start is map, no start item, and the diagnostics name the map", () => {
		const repo = repoWith({ "docs/maps/launch.md": "```odin-map\n{ nope }\n" });
		const { exitCode, env } = init(repo.dir);
		expect(exitCode).toBe(0);
		expect(env.data.start).toBe("map");
		expect(env.data.start_item).toBeNull();
		expect(
			env.diagnostics.filter((d) => d.startsWith("docs/maps/launch.md: ")),
		).not.toEqual([]);
	});

	it("a Markdown file in docs/maps/ that is no map never makes the start a map", () => {
		const repo = repoWith({ "docs/maps/level1.md": "# Level 1\n" });
		const { env } = init(repo.dir);
		expect(env.data.start).toBe("existing");
		expect(env.diagnostics).toContain(
			"docs/maps/level1.md: not read as a map (no odin-map block)",
		);
	});

	it("a maps folder that cannot be listed is named in the diagnostics, never read as no map", () => {
		const repo = repoWith({ "docs/maps": "not a folder\n" });
		const { env } = init(repo.dir);
		expect(env.data.start).toBe("map");
		expect(env.data.start_item).toBeNull();
		expect(env.diagnostics).toContain("docs/maps: not a folder");
	});
});

describe("odin init: suite detection", () => {
	const detected = (files) => init(repoWith(files).dir).env.data.suite;
	const pkg = (test) => JSON.stringify({ scripts: { test } });

	it("package.json with a pnpm lockfile: pnpm test", () => {
		expect(
			detected({ "package.json": pkg("vitest run"), "pnpm-lock.yaml": "" }),
		).toEqual({
			detected: ["pnpm", "test"],
			from: "package.json scripts.test",
			configured: null,
			script: "vitest run",
		});
	});

	it("the packageManager field of package.json, before any lockfile", () => {
		const manifest = {
			packageManager: "pnpm@9.0.0",
			scripts: { test: "vitest run" },
		};
		const files = { "package.json": JSON.stringify(manifest) };
		expect(detected(files).detected).toEqual(["pnpm", "test"]);
		expect(detected({ ...files, "yarn.lock": "" }).detected).toEqual([
			"pnpm",
			"test",
		]);
	});

	it("package.json with a yarn lockfile: yarn test", () => {
		const suite = detected({ "package.json": pkg("jest"), "yarn.lock": "" });
		expect(suite.detected).toEqual(["yarn", "test"]);
	});

	it("package.json with a bun lockfile, either name: bun test", () => {
		for (const lock of ["bun.lockb", "bun.lock"]) {
			const suite = detected({ "package.json": pkg("bun test"), [lock]: "" });
			expect(suite.detected, lock).toEqual(["bun", "test"]);
		}
	});

	it("package.json with no lockfile: npm test", () => {
		expect(detected({ "package.json": pkg("jest") }).detected).toEqual([
			"npm",
			"test",
		]);
	});

	it("npm's placeholder test script is not a suite", () => {
		const placeholder = 'echo "Error: no test specified" && exit 1';
		expect(detected({ "package.json": pkg(placeholder) })).toEqual({
			detected: null,
			from: null,
			configured: null,
			script: null,
		});
	});

	it("pyproject.toml that configures pytest: pytest", () => {
		const suite = detected({
			"pyproject.toml": '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
		});
		expect(suite).toEqual({
			detected: ["pytest"],
			from: "pyproject.toml pytest",
			configured: null,
			script: null,
		});
	});

	it("a tests folder with test_*.py: pytest, through uv when uv.lock exists", () => {
		expect(detected({ "tests/test_a.py": "" })).toEqual({
			detected: ["pytest"],
			from: "tests/test_*.py",
			configured: null,
			script: null,
		});
		expect(detected({ "tests/test_a.py": "", "uv.lock": "" }).detected).toEqual(
			["uv", "run", "pytest"],
		);
	});

	it("Cargo.toml: cargo test", () => {
		expect(detected({ "Cargo.toml": '[package]\nname = "x"\n' })).toEqual({
			detected: ["cargo", "test"],
			from: "Cargo.toml",
			configured: null,
			script: null,
		});
	});

	it("go.mod: go test ./...", () => {
		expect(detected({ "go.mod": "module x\n" })).toEqual({
			detected: ["go", "test", "./..."],
			from: "go.mod",
			configured: null,
			script: null,
		});
	});

	it("nothing to detect: all null", () => {
		expect(detected({ "README.md": "x\n" })).toEqual({
			detected: null,
			from: null,
			configured: null,
			script: null,
		});
	});

	it("a detected suite is only proposed, never written", () => {
		const repo = repoWith({ "go.mod": "module x\n" });
		const { env } = init(repo.dir, ["--write"]);
		expect(env.data.config).not.toHaveProperty("suite");
		expect(JSON.parse(repo.read(".odin/config.json"))).not.toHaveProperty(
			"suite",
		);
	});

	it("configured names the command the config already holds", () => {
		const repo = repoWith({
			".odin/config.json": '{"version":1,"suite":{"command":["make","test"]}}',
		});
		expect(init(repo.dir).env.data.suite.configured).toEqual(["make", "test"]);
	});
});

describe("odin init --suite", () => {
	it("with --write: writes suite.command split into words, keeping every other key", () => {
		const repo = repoWith({
			".odin/config.json": '{"version":1,"seam_fit":{"max_areas":3}}',
		});
		const { exitCode, env } = init(repo.dir, [
			"--suite",
			"pnpm test -- --run 'a b'",
			"--write",
		]);
		expect(exitCode).toBe(0);
		expect(JSON.parse(repo.read(".odin/config.json"))).toEqual({
			$schema: "./config.schema.json",
			version: 1,
			seam_fit: { max_areas: 3 },
			suite: { command: ["pnpm", "test", "--", "--run", "a b"] },
		});
		expect(env.data.suite.configured).toBeNull();
		expect(init(repo.dir).env.data.suite.configured).toEqual([
			"pnpm",
			"test",
			"--",
			"--run",
			"a b",
		]);
	});

	it("on a first run with --write: the new config holds version and the suite", () => {
		const repo = repoWith();
		init(repo.dir, ["--suite", "pytest", "--write"]);
		expect(JSON.parse(repo.read(".odin/config.json"))).toEqual({
			$schema: "./config.schema.json",
			version: 1,
			suite: { command: ["pytest"] },
		});
	});

	it("a config with a byte order mark is read; left as it is when nothing changes", () => {
		const text = '\uFEFF{"$schema":"./config.schema.json","version":1}';
		const repo = repoWith({ ".odin/config.json": text });
		const { exitCode, env } = init(repo.dir, ["--write"]);
		expect(exitCode, JSON.stringify(env)).toBe(0);
		expect(repo.read(".odin/config.json")).toBe(text);
		init(repo.dir, ["--suite", "pytest", "--write"]);
		expect(JSON.parse(repo.read(".odin/config.json")).suite).toEqual({
			command: ["pytest"],
		});
	});

	it("a dry run shows the diff and writes nothing", () => {
		const text = '{"$schema":"./config.schema.json","version":1}';
		const repo = repoWith({ ".odin/config.json": text });
		const { env } = init(repo.dir, ["--suite", "cargo test"]);
		const change = env.data.changes.find((c) => c.path === ".odin/config.json");
		expect(change.action).toBe("update");
		expect(change.diff).toContain('+\t"suite": {');
		expect(env.data.config.suite).toEqual({ command: ["cargo", "test"] });
		expect(repo.read(".odin/config.json")).toBe(text);
	});

	it("the same command already configured: no change", () => {
		const text =
			'{"$schema":"./config.schema.json","version":1,"suite":{"command":["go","test","./..."]}}';
		const repo = repoWith({ ".odin/config.json": text });
		const { env } = init(repo.dir, ["--suite", "go test ./...", "--write"]);
		const change = env.data.changes.find((c) => c.path === ".odin/config.json");
		expect(change.action).toBe("none");
		expect(repo.read(".odin/config.json")).toBe(text);
	});

	it("a blank command is refused, exit 2, nothing written", () => {
		for (const blank of ["", "   "]) {
			const repo = repoWith();
			const { exitCode, env } = init(repo.dir, ["--suite", blank, "--write"]);
			expect(exitCode, JSON.stringify(blank)).toBe(2);
			expect(env.summary).toContain("--suite");
			expect(() => repo.read(".odin/config.json")).toThrow();
		}
	});

	it("an unterminated quote is refused, exit 2", () => {
		const { exitCode, env } = init(repoWith().dir, ["--suite", "pnpm 'test"]);
		expect(exitCode).toBe(2);
		expect(env.summary).toContain("--suite");
	});

	it("an empty word is refused, exit 2, nothing written", () => {
		const repo = repoWith();
		const { exitCode, env } = init(repo.dir, [
			"--suite",
			"pytest ''",
			"--write",
		]);
		expect(exitCode).toBe(2);
		expect(env.summary).toContain("non-empty words");
		expect(() => repo.read(".odin/config.json")).toThrow();
	});

	it("a control character such as a newline is refused, exit 2", () => {
		for (const line of ["pytest\n-x", "pytest '-x\r'"]) {
			const { exitCode, env } = init(repoWith().dir, ["--suite", line]);
			expect(exitCode, JSON.stringify(line)).toBe(2);
			expect(env.summary).toContain("control character");
		}
	});

	it("a double-quoted word is read as a shell reads it", () => {
		const repo = repoWith();
		init(repo.dir, ["--suite", 'pytest -k "a b"', "--write"]);
		expect(JSON.parse(repo.read(".odin/config.json")).suite.command).toEqual([
			"pytest",
			"-k",
			"a b",
		]);
	});

	/** `--suite line --write` in a new repository: refused, and nothing written. */
	const refusal = (line) => {
		const repo = repoWith();
		const { exitCode, env } = init(repo.dir, ["--suite", line, "--write"]);
		expect(exitCode, line).toBe(2);
		expect(() => repo.read(".odin/config.json"), line).toThrow();
		return env.summary;
	};

	it.each([
		["npm run lint && npm test", "&&"],
		["npm run lint&&npm test", "&&"],
		["npm run lint || npm test", "||"],
		["npm run lint; npm test", ";"],
		["npm test | tee out.txt", "|"],
		["npm run lint & npm test", "&"],
		["npm test > out.txt", ">"],
		["npm test 2>&1", ">"],
		["npm test < in.txt", "<"],
		["(npm test)", "("],
		["npm test -- $DIR", "$D"],
		["npm test -- $(ls)", "$("],
		["npm test -- `ls`", "`"],
		["CI=1 npm test", "CI="],
	])(
		"a command that needs a shell is refused, with a way that works: %s",
		(line, found) => {
			const summary = refusal(line);
			expect(summary).toContain(`\`${found}\``);
			expect(summary).toContain("needs a shell");
			expect(summary).toContain("in one script");
		},
	);

	it.each([
		["node -e 'a(); b()'", ["node", "-e", "a(); b()"]],
		[
			"sh -c 'npm run lint && npm test'",
			["sh", "-c", "npm run lint && npm test"],
		],
		["vitest -t '^a$|b'", ["vitest", "-t", "^a$|b"]],
		["pytest it\\'s", ["pytest", "it's"]],
	])("shell characters in quotes are plain text: %s", (line, words) => {
		const repo = repoWith();
		expect(init(repo.dir, ["--suite", line, "--write"]).exitCode).toBe(0);
		expect(JSON.parse(repo.read(".odin/config.json")).suite.command).toEqual(
			words,
		);
	});

	it.each([
		[".venv\\Scripts\\python.exe -m pytest", ".venv/Scripts/python.exe"],
		["C:\\tools\\py.exe -m pytest", "C:/tools/py.exe"],
		["\\\\server\\share\\py.exe -m pytest", "//server/share/py.exe"],
		["pytest tests\\*.py", "tests/*.py"],
	])(
		"a backslash that would be lost is refused, naming the / form: %s",
		(line, works) => {
			const summary = refusal(line);
			expect(summary).toContain("backslash");
			expect(summary).toContain(works);
		},
	);

	it("a trailing backslash before a blank would join two words: refused", () => {
		expect(refusal("pytest tests\\ -v")).toContain("backslash");
	});

	it("a network path in double quotes would lose a backslash: refused", () => {
		expect(refusal('"\\\\server\\share\\py.exe" -m pytest')).toContain(
			"backslash",
		);
	});

	it.each(["'", '"'])("a Windows path in %s quotes is kept", (quote) => {
		const repo = repoWith();
		const line = `${quote}.venv\\Scripts\\python.exe${quote} -m pytest`;
		init(repo.dir, ["--suite", line, "--write"]);
		expect(JSON.parse(repo.read(".odin/config.json")).suite.command).toEqual([
			".venv\\Scripts\\python.exe",
			"-m",
			"pytest",
		]);
	});

	it.each([
		[
			'dotnet test --logger "trx;LogFileName=r.trx"',
			["dotnet", "test", "--logger", "trx;LogFileName=r.trx"],
		],
		["mvn test -Dtest='Outer$Inner'", ["mvn", "test", "-Dtest=Outer$Inner"]],
		[
			"vitest run 'src/routes/$id.test.ts'",
			["vitest", "run", "src/routes/$id.test.ts"],
		],
		["node -e 'a;b'", ["node", "-e", "a;b"]],
		["uv run --with '>=8' pytest", ["uv", "run", "--with", ">=8", "pytest"]],
		[
			'java -cp "lib/a.jar;lib/b.jar" Main',
			["java", "-cp", "lib/a.jar;lib/b.jar", "Main"],
		],
		["java -cp 'build;lib/*;' M", ["java", "-cp", "build;lib/*;", "M"]],
		["msbuild '/t:Clean;Build'", ["msbuild", "/t:Clean;Build"]],
		['vitest -t "\\\\d+"', ["vitest", "-t", "\\d+"]],
	])("a quoted word is kept as it is: %s", (line, words) => {
		const { exitCode, env } = init(repoWith().dir, ["--suite", line]);
		expect(exitCode, env.summary).toBe(0);
		expect(env.verdict).toBe("acceptable");
		expect(env.data.config.suite.command).toEqual(words);
	});

	it("what the queue would refuse is refused, quoted or not", () => {
		expect(refusal("npm run lint '&&' npm test")).toContain("in one script");
		expect(refusal("sh -c true npm test")).toContain("only that text");
	});

	it("a saved command that needs a shell is never a plain success, and --suite replaces it", () => {
		const saved = ["npm", "run", "lint", "&&", "npm", "test"];
		const repo = repoWith({
			".odin/config.json": JSON.stringify({
				version: 1,
				suite: { command: saved },
			}),
		});
		const found = init(repo.dir);
		expect(found.exitCode).toBe(0);
		expect(found.env.verdict).toBe("uncertain");
		expect(found.env.summary).toContain("a saved command cannot run as it is");
		expect(found.env.diagnostics.join("\n")).toContain("suite.command[3]");
		const { exitCode, env } = init(repo.dir, [
			"--suite",
			"npm run check",
			"--write",
		]);
		expect(exitCode).toBe(0);
		expect(env.verdict).toBe("acceptable");
		expect(env.data.suite.configured).toEqual(saved);
		expect(JSON.parse(repo.read(".odin/config.json")).suite.command).toEqual([
			"npm",
			"run",
			"check",
		]);
	});

	it("a dollar sign inside double quotes is refused with a hint to use single quotes", () => {
		const { exitCode, env } = init(repoWith().dir, ["--suite", 'echo "$X"']);
		expect(exitCode).toBe(2);
		expect(env.summary).toContain("single quotes");
	});
});
