// tests/odin-doctor.test.mjs — `odin doctor`, the read-only check of the environment Odin
// runs in. Each check is ok, problem or unknown (never ok when unsure); the verdict reads
// them: all ok -> acceptable (exit 0), an unknown and no problem -> uncertain (exit 0),
// any problem -> changes-required (exit 1), a broken call -> broken (exit 2, data null).
// A malformed `.odin/config.json` or `.odin-lanes.json` is a problem check, not a broken
// call. Most cases run the command in-process (runCli, the same dispatcher bin/odin
// calls) on zoo repositories; the schema and the help list go through the real bin/odin.
// The pure judges (node, git, longpaths, autocrlf) are called directly, so a Windows-only
// or a missing-git case is pinned on every OS.

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { LANE_CONFIG_FILES } from "../skills/_shared/source-vocab.mjs";
import { runCli } from "../src/cli.ts";
import {
	autocrlfCheck,
	gitCheck,
	guidanceCheck,
	longpathsCheck,
	nodeCheck,
	odinIgnoreCheck,
} from "../src/doctor-checks.ts";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import { pythonToolchain, uvSlice } from "./fixtures/zoo/python.mjs";
import {
	cleanupZoo,
	odinIn,
	ZOO_TIMEOUT,
	zooFolder,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";

afterEach(cleanupZoo);

const IDS = [
	"node",
	"git",
	"longpaths",
	"autocrlf",
	"runners",
	"config",
	"python",
	"ast_grep",
	"lanes",
	"guidance",
	"odin_ignore",
];

/** `odin doctor ...args` run in-process in `cwd`: exit code, envelope, one check. */
const doctor = (cwd, args = []) => {
	const { text, exitCode } = runCli(["doctor", ...args], { cwd });
	const envelope = JSON.parse(text);
	const check = (id) => envelope.data?.checks.find((c) => c.id === id);
	return { exitCode, envelope, check };
};

/** A repository whose every check is ok: vitest linked at the root, longpaths on. */
const healthyRepo = () => {
	const repo = zooRepo(undefined, { longpaths: true });
	repo.put("package.json", '{ "name": "app", "type": "module" }\n');
	repo.put("tests/a.test.mjs", "");
	linkVitest(repo);
	repo.commit("base");
	return repo;
};

/** A fake `.venv` in `repo`'s `folder` (an empty python.exe is enough for runner
    detection) with `site` files (`{ name: text }`) in its Windows-layout site-packages;
    no site-packages folder when `site` is null. */
const fakeVenv = (repo, site = {}, folder = "") => {
	const at = (path) => (folder ? `${folder}/${path}` : path);
	repo.put(at(".venv/Scripts/python.exe"), "");
	if (site !== null) {
		mkdirSync(join(repo.dir, ...at(".venv/Lib/site-packages").split("/")), {
			recursive: true,
		});
		for (const [name, text] of Object.entries(site))
			repo.put(at(`.venv/Lib/site-packages/${name}`), text);
	}
	repo.put(at(".gitignore"), "node_modules/\n.venv/\n");
};

/** A uv-shaped Python project (pyproject.toml, a src package, one test). */
const pythonRepo = () => {
	const repo = zooRepo();
	repo.put("pyproject.toml", '[project]\nname = "demo"\nversion = "0.1.0"\n');
	repo.put("src/demo/__init__.py", "");
	repo.put("tests/test_demo.py", "def test_x():\n    pass\n");
	return repo;
};

const run = (status, stdout = "", stderr = "") => ({
	ok: status === 0,
	status,
	stdout,
	stderr,
});
const SPAWN_FAILED = run(null, "", "spawnSync git ENOENT");

describe("odin doctor: the verdict", () => {
	it("every check ok -> acceptable, exit 0, one check per id in order", () => {
		const { exitCode, envelope } = doctor(healthyRepo().dir);
		expect(envelope.data.checks.map((c) => c.id)).toEqual(IDS);
		expect(
			envelope.data.checks.filter((c) => c.status !== "ok"),
			"every check ok",
		).toEqual([]);
		expect(envelope).toMatchObject({
			contract: 1,
			command: "doctor",
			status: "ok",
			verdict: "acceptable",
		});
		expect(exitCode).toBe(0);
	});

	it("an unknown and no problem -> uncertain, exit 0", () => {
		const repo = zooRepo(undefined, { longpaths: true });
		repo.put("README.md", "no tests\n");
		repo.commit("base");
		const { exitCode, envelope, check } = doctor(repo.dir);
		expect(check("runners").status).toBe("unknown");
		expect(envelope.data.checks.some((c) => c.status === "problem")).toBe(
			false,
		);
		expect(envelope.verdict).toBe("uncertain");
		expect(exitCode).toBe(0);
	});

	it("any problem -> changes-required, exit 1, the summary naming it", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", "{ not json");
		const { exitCode, envelope } = doctor(repo.dir);
		expect(envelope.verdict).toBe("changes-required");
		expect(envelope.summary).toContain("config");
		expect(exitCode).toBe(1);
	});

	it("a broken call (an unknown option, a folder that is not there) -> broken, exit 2, data null", () => {
		const bad = doctor(healthyRepo().dir, ["--nope"]);
		expect(bad.exitCode).toBe(2);
		expect(bad.envelope).toMatchObject({
			status: "broken",
			verdict: "broken",
			data: null,
		});
		expect(bad.envelope.diagnostics[0]).toMatch(/^broken: /);
		const gone = doctor(join(zooFolder(), "missing"));
		expect(gone.exitCode).toBe(2);
		expect(gone.envelope.verdict).toBe("broken");
	});

	it("data.lines holds one readable line per check, then the tools line, then NEXT", () => {
		const { envelope } = doctor(healthyRepo().dir);
		expect(envelope.data.lines).toHaveLength(IDS.length + 2);
		expect(envelope.data.lines.at(-2)).toMatch(/^info {4}tools: present /);
		expect(envelope.data.lines.at(-1)).toBe(`NEXT: ${envelope.next}`);
		for (const [i, line] of envelope.data.lines.slice(0, -2).entries()) {
			expect(line).not.toContain("\n");
			expect(line).toMatch(new RegExp(`^ok +${IDS[i]}: `));
		}
	});
});

describe("odin doctor: node", () => {
	it.each([
		[{ version: "24.1.0", typescript: "strip" }, "ok"],
		[{ version: "25.0.0", typescript: "strip" }, "ok"],
		[{ version: "22.12.0", typescript: "strip" }, "problem"],
		[{ version: "24.1.0", typescript: false }, "problem"],
		[{ version: "24.1.0", typescript: undefined }, "unknown"],
	])("%o -> %s", (input, status) => {
		const check = nodeCheck(input);
		expect(check.id).toBe("node");
		expect(check.status).toBe(status);
		expect(check.summary).toContain(input.version);
	});
});

describe("odin doctor: git", () => {
	it("git and a repository -> ok, naming the version", () => {
		const check = gitCheck(
			run(0, "git version 2.50.1\n"),
			run(0, "/work/app\n"),
		);
		expect(check).toMatchObject({ id: "git", status: "ok" });
		expect(check.summary).toContain("git version 2.50.1");
	});

	it("no git on PATH -> problem", () => {
		const check = gitCheck(SPAWN_FAILED, SPAWN_FAILED);
		expect(check.status).toBe("problem");
		expect(check.summary).toMatch(/git not found/);
	});

	it("a folder outside any repository -> a git problem, and the file-list checks unknown", () => {
		const { exitCode, check } = doctor(zooFolder());
		expect(check("git").status).toBe("problem");
		expect(check("git").summary).toMatch(/not a git repository/);
		expect(check("runners").status).toBe("unknown");
		expect(check("python").status).toBe("unknown");
		expect(exitCode).toBe(1);
		expect(check("git").detail).toEqual([
			"fix: run `git init` in this folder, or go to your project folder",
		]);
	});

	it("a repository git refuses for another reason gets no `git init` advice", () => {
		for (const why of [
			"fatal: not a git repository: /gone/.git/worktrees/a",
			"fatal: detected dubious ownership in repository at '/work/app'",
		]) {
			const check = gitCheck(run(0, "git version 2.50.1\n"), run(128, "", why));
			expect(check.status).toBe("problem");
			expect(check).not.toHaveProperty("detail");
		}
	});
});

describe("odin doctor: core.longpaths (Windows only)", () => {
	it("off Windows it is ok, saying so", () => {
		const check = longpathsCheck("linux", run(1));
		expect(check).toMatchObject({ status: "ok", summary: "not Windows" });
	});

	it.each([
		["true", run(0, "true\n"), "ok"],
		["false", run(0, "false\n"), "problem"],
		["unset", run(1), "problem"],
		["a bad value", run(128, "", "fatal: bad boolean config value"), "problem"],
		["git missing", SPAWN_FAILED, "unknown"],
	])("on Windows, %s -> %s", (_name, gitRun, status) => {
		expect(longpathsCheck("win32", gitRun).status).toBe(status);
	});

	it("through the command: the repository's own setting is read", () => {
		const on = doctor(healthyRepo().dir).check("longpaths");
		expect(on.status).toBe("ok");
		const repo = healthyRepo();
		repo.git("config", "core.longpaths", "false");
		const off = doctor(repo.dir).check("longpaths");
		expect(off.status).toBe(process.platform === "win32" ? "problem" : "ok");
	});
});

describe("odin doctor: core.autocrlf (information only)", () => {
	it.each([
		[run(0, "true\n"), "ok", "true"],
		[run(0, "input\n"), "ok", "input"],
		[run(1), "ok", "not set"],
		[SPAWN_FAILED, "unknown", "git"],
	])("%o -> %s", (gitRun, status, words) => {
		const check = autocrlfCheck(gitRun);
		expect(check.status).toBe(status);
		expect(check.summary).toContain(words);
	});

	it("through the command: the value is in the summary", () => {
		const repo = zooRepo(undefined, { autocrlf: true });
		repo.put("README.md", "x\n");
		repo.commit("base");
		const check = doctor(repo.dir).check("autocrlf");
		expect(check.status).toBe("ok");
		expect(check.summary).toContain("true");
	});
});

describe("odin doctor: guidance (information only)", () => {
	const file = (state, extra = {}) => ({
		path: "src/AGENTS.md",
		kind: "agents",
		folder: "src",
		state,
		threshold: 20,
		...extra,
	});

	it.each([
		[{ status: "ok", files: [] }, "ok", "no guidance files"],
		[{ status: "ok", files: [file("fresh", { commits: 1 })] }, "ok", "1 fresh"],
		[
			{ status: "ok", files: [file("stale", { commits: 25 })] },
			"ok",
			"1 stale",
		],
		[{ status: "ok", files: [file("uncommitted")] }, "ok", "1 uncommitted"],
		[
			{
				status: "ok",
				files: [file("unknown", { why: "not tracked in git" })],
			},
			"ok",
			"1 unknown",
		],
		[
			{ status: "ok", files: [file("unknown", { why: "broken link" })] },
			"unknown",
			"1 unknown",
		],
		[
			{ status: "unknown", why: "not a git repository" },
			"unknown",
			"not a git",
		],
	])("%o -> %s, never problem", (report, status, words) => {
		const check = guidanceCheck(report);
		expect(check.id).toBe("guidance");
		expect(check.status).toBe(status);
		expect(check.summary).toContain(words);
	});

	it(
		"pin 8: stale guidance keeps doctor ok (acceptable), the file in the detail",
		() => {
			const repo = healthyRepo();
			repo.put("src/AGENTS.md", "# src\n");
			repo.commit("guide");
			for (let i = 0; i < 21; i++) {
				repo.put("src/a.ts", `export const v = ${i};\n`);
				repo.commit(`change ${i}`);
			}
			const { exitCode, envelope, check } = doctor(repo.dir);
			expect(check("guidance")).toMatchObject({
				status: "ok",
				summary: expect.stringContaining("1 stale"),
				detail: [expect.stringMatching(/^src\/AGENTS\.md: stale \(21 commits/)],
			});
			expect(envelope.verdict).toBe("acceptable");
			expect(exitCode).toBe(0);
		},
		ZOO_TIMEOUT,
	);

	it("outside git the guidance check is unknown", () => {
		expect(doctor(zooFolder()).check("guidance").status).toBe("unknown");
	});
});

describe("odin doctor: odin_ignore (information only)", () => {
	const GREPTILE_HINT =
		'Greptile (greptile.json or .greptile/config.json): add ".odin/**" to ignorePatterns (newline-separated string)';
	const CODERABBIT_HINT =
		'CodeRabbit (.coderabbit.yaml): add "!.odin/**" under reviews.path_filters (v2) or reviews.behavior.path_filters (v3)';

	it("untracked .odin/ files produce no warning", () => {
		const repo = healthyRepo();
		repo.put(".odin/notes.md", "local only\n");
		const untracked = doctor(repo.dir);
		expect(untracked.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: "no tracked .odin/ files",
		});
		expect(untracked.envelope.verdict).toBe("acceptable");

		repo.put(".gitignore", ".odin/\n");
		repo.commit("ignore odin");
		repo.put(".odin/local.md", "ignored\n");
		expect(doctor(repo.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: "no tracked .odin/ files",
		});
	});

	it("tracked .odin/ with no bot config gives advisory detail for Greptile and CodeRabbit", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(".odin/lessons/example.md", "# lesson\n");
		repo.commit("track odin");
		const { exitCode, envelope, check } = doctor(repo.dir);
		expect(exitCode).toBe(0);
		expect(envelope.verdict).toBe("acceptable");
		expect(check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"2 tracked .odin/ file(s); if using external PR review bots, exclude .odin/**",
			detail: [GREPTILE_HINT, CODERABBIT_HINT],
		});
	});

	it("tracked .odin/ with Greptile or CodeRabbit configs missing .odin/** warns without breaking verdict", () => {
		const greptileRepo = healthyRepo();
		greptileRepo.put(".odin/config.json", '{ "version": 1 }\n');
		greptileRepo.put(
			"greptile.json",
			JSON.stringify({ ignorePatterns: "dist/**\nnode_modules/**\n" }),
		);
		greptileRepo.commit("track odin and greptile");
		const g = doctor(greptileRepo.dir);
		expect(g.exitCode).toBe(0);
		expect(g.envelope.verdict).toBe("acceptable");
		expect(g.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: greptile.json do not exclude .odin/**",
			detail: [GREPTILE_HINT],
		});

		// Unparseable Greptile JSON counts as NOT excluding .odin/.
		greptileRepo.put(".greptile/config.json", "{ not json");
		const broken = doctor(greptileRepo.dir);
		expect(broken.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: greptile.json, .greptile/config.json do not exclude .odin/**",
			detail: [GREPTILE_HINT],
		});

		const crRepo = healthyRepo();
		crRepo.put(".odin/config.json", '{ "version": 1 }\n');
		crRepo.put(
			".coderabbit.yaml",
			[
				"reviews:",
				"  path_filters:",
				"    # - '!.odin/**'",
				"    - '!dist/**'",
			].join("\n"),
		);
		crRepo.commit("track odin and coderabbit");
		const cr = doctor(crRepo.dir);
		expect(cr.exitCode).toBe(0);
		expect(cr.envelope.verdict).toBe("acceptable");
		expect(cr.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
			detail: [CODERABBIT_HINT],
		});
	});

	it("tracked .odin/ with Greptile and CodeRabbit v2/v3 configs excluding .odin/** is clean ok with no detail", () => {
		const repoV2 = healthyRepo();
		repoV2.put(".odin/config.json", '{ "version": 1 }\n');
		repoV2.put(
			"greptile.json",
			JSON.stringify({ ignorePatterns: "dist/**\n.odin/**\n" }),
		);
		repoV2.put(
			".coderabbit.yaml",
			'reviews:\n  path_filters:\n    - "!.odin/**"\n',
		);
		repoV2.commit("track odin with v2 configs");
		expect(doctor(repoV2.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: "1 tracked .odin/ file(s); PR review bot configs exclude .odin/",
		});

		const repoV3 = healthyRepo();
		repoV3.put(".odin/config.json", '{ "version": 1 }\n');
		repoV3.put(
			".greptile/config.json",
			JSON.stringify({ ignorePatterns: ".odin/*" }),
		);
		repoV3.put(
			".coderabbit.yml",
			"reviews:\n  behavior:\n    path_filters: ['!.odin/**']\n",
		);
		repoV3.commit("track odin with v3 configs");
		expect(doctor(repoV3.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: "1 tracked .odin/ file(s); PR review bot configs exclude .odin/",
		});
	});

	it("a CodeRabbit '!.odin/*' filter is not recursive, so it does not exclude .odin/", () => {
		const repo = healthyRepo();
		repo.put(".odin/lessons/example.md", "# lesson\n");
		repo.put(
			".coderabbit.yaml",
			"reviews:\n  path_filters:\n    - '!.odin/*'\n",
		);
		repo.commit("track odin with a one-level coderabbit filter");
		expect(doctor(repo.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
			detail: [CODERABBIT_HINT],
		});

		repo.put(
			".coderabbit.yaml",
			"reviews:\n  path_filters: ['!dist/**', \"!.odin/**/*\"]\n",
		);
		expect(doctor(repo.dir).check("odin_ignore").summary).toBe(
			"1 tracked .odin/ file(s); PR review bot configs exclude .odin/",
		);
	});

	it("a CodeRabbit path_filters example inside a block scalar or another key does not count", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(
			".coderabbit.yaml",
			[
				"reviews:",
				'  path_filters: ["!dist/**"]',
				"  path_instructions:",
				'    - path: "**"',
				"      instructions: |",
				"        Example configuration:",
				'        path_filters: ["!.odin/**"]',
				"        path_filters:",
				"          - '!.odin/**'",
				"  tools:",
				"    path_filters:",
				"      - '!.odin/**'",
				"path_filters:",
				"  - '!.odin/**'",
			].join("\n"),
		);
		repo.commit("track odin with an example-only coderabbit filter");
		expect(doctor(repo.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
			detail: [CODERABBIT_HINT],
		});

		// The real filter after the instructions still counts, in either location.
		for (const config of [
			"reviews:\n  path_instructions:\n    - path: '**'\n      instructions: >-\n        path_filters: []\n  path_filters:\n  - '!.odin/**'\n",
			'reviews:\n  behavior:\n    path_filters: [\n      "!dist/**",\n      "!.odin/**"\n    ]\n',
		]) {
			repo.put(".coderabbit.yaml", config);
			expect(doctor(repo.dir).check("odin_ignore").summary).toBe(
				"1 tracked .odin/ file(s); PR review bot configs exclude .odin/",
			);
		}
	});

	it("an unquoted, tab-indented or unclosed CodeRabbit filter does not exclude .odin/", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(".coderabbit.yaml", "reviews:\n  path_filters: []\n");
		repo.commit("track odin with a coderabbit config");
		for (const config of [
			// YAML reads `!.odin/**` unquoted as a `!` tag, not as that string.
			"reviews:\n  path_filters:\n    - !.odin/**\n",
			"reviews:\n  path_filters: [!.odin/**]\n",
			// YAML forbids tabs in indentation: the file cannot be read.
			"reviews:\n\tpath_filters:\n\t\t- '!.odin/**'\n",
			'reviews:\n  path_filters:\n  \t- "!.odin/**"\n',
			'reviews:\n  path_filters: ["!.odin/**",\n',
			// A tab-indented line elsewhere still makes the whole file unreadable.
			"reviews:\n  path_filters:\n    - '!.odin/**'\n\tother: x\n",
			// A line less indented than the scalar's first text line ends the scalar.
			"reviews:\n  path_filters:\n    - '!.odin/**'\n  x: |\n      content\n    \tmore\n",
		]) {
			repo.put(".coderabbit.yaml", config);
			expect(doctor(repo.dir).check("odin_ignore"), config).toEqual({
				id: "odin_ignore",
				status: "ok",
				summary:
					"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
				detail: [CODERABBIT_HINT],
			});
		}
	});

	it("a literal dotted CodeRabbit key is not the nested reviews.path_filters", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(".coderabbit.yaml", "reviews:\n  path_filters: []\n");
		repo.commit("track odin with a coderabbit config");
		for (const config of [
			'"reviews.path_filters": ["!.odin/**"]\n',
			"reviews:\n  behavior.path_filters:\n    - '!.odin/**'\n",
		]) {
			repo.put(".coderabbit.yaml", config);
			expect(doctor(repo.dir).check("odin_ignore").summary, config).toBe(
				"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
			);
		}
	});

	it("any line starting with a tab warns, even inside block-scalar text (false warning, never false clean)", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(
			".coderabbit.yaml",
			[
				"reviews:",
				"  path_filters:",
				"    - '!.odin/**'",
				"  path_instructions:",
				'    - path: "**"',
				"      instructions: |",
				"        Keep\tthis aligned.",
				"        \tIndented with a tab after spaces.",
				"",
			].join("\n"),
		);
		repo.commit("track odin with tabs inside coderabbit instructions");
		expect(doctor(repo.dir).check("odin_ignore").summary).toBe(
			"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**",
		);
	});

	it("a .coderabbit.yaml that is a dangling link or a folder is uninspectable, not missing the exclusion", (ctx) => {
		const uninspectable = (code) => ({
			id: "odin_ignore",
			status: "ok",
			summary: `1 tracked .odin/ file(s); warning: unable to inspect .coderabbit.yaml (${code})`,
			detail: [
				`.coderabbit.yaml: unable to inspect (${code})`,
				CODERABBIT_HINT,
			],
		});
		const folderRepo = healthyRepo();
		folderRepo.put(".odin/config.json", '{ "version": 1 }\n');
		folderRepo.commit("track odin");
		mkdirSync(join(folderRepo.dir, ".coderabbit.yaml"));
		expect(doctor(folderRepo.dir).check("odin_ignore")).toEqual(
			uninspectable("EISDIR"),
		);

		const linkRepo = healthyRepo();
		linkRepo.put(".odin/config.json", '{ "version": 1 }\n');
		linkRepo.commit("track odin");
		const why = danglingLink(join(linkRepo.dir, ".coderabbit.yaml"));
		if (why) ctx.skip(why);
		expect(doctor(linkRepo.dir).check("odin_ignore")).toEqual(
			uninspectable("ENOENT"),
		);
	});

	it("an empty .greptile folder, or a .greptile link to a real folder, still reads clean", (ctx) => {
		const CLEAN =
			"1 tracked .odin/ file(s); PR review bot configs exclude .odin/";
		const emptyRepo = healthyRepo();
		emptyRepo.put(".odin/config.json", '{ "version": 1 }\n');
		emptyRepo.put(
			"greptile.json",
			JSON.stringify({ ignorePatterns: ".odin/**" }),
		);
		emptyRepo.commit("track odin with an excluding greptile.json");
		mkdirSync(join(emptyRepo.dir, ".greptile"));
		expect(doctor(emptyRepo.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: CLEAN,
		});

		const linkRepo = healthyRepo();
		linkRepo.put(".odin/config.json", '{ "version": 1 }\n');
		linkRepo.put(
			"shared-greptile/config.json",
			JSON.stringify({ ignorePatterns: ".odin/**" }),
		);
		linkRepo.commit("track odin with a shared greptile folder");
		try {
			symlinkSync(
				join(linkRepo.dir, "shared-greptile"),
				join(linkRepo.dir, ".greptile"),
				"junction",
			);
		} catch (error) {
			if (error?.code === "EPERM" || error?.code === "EACCES")
				ctx.skip(`unavailable: cannot create a link here (${error.code})`);
			throw error;
		}
		expect(doctor(linkRepo.dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary: CLEAN,
		});
	});

	it("a .greptile link to a missing folder is uninspectable, never clean", (ctx) => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put("greptile.json", JSON.stringify({ ignorePatterns: ".odin/**" }));
		repo.commit("track odin with an excluding greptile.json");
		const why = danglingLink(join(repo.dir, ".greptile"));
		if (why) ctx.skip(why);
		const res = doctor(repo.dir);
		expect(res.exitCode).toBe(0);
		expect(res.envelope.verdict).toBe("acceptable");
		expect(res.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: unable to inspect .greptile/config.json (link to a missing folder)",
			detail: [
				".greptile/config.json: unable to inspect (link to a missing folder)",
				GREPTILE_HINT,
			],
		});
	});

	it("outside git returns unknown", () => {
		const dir = zooFolder();
		expect(odinIgnoreCheck(dir, { why: "not a git repository" })).toEqual({
			id: "odin_ignore",
			status: "unknown",
			summary: "odin ignore unknown (not a git repository)",
		});
		expect(doctor(dir).check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "unknown",
			summary: "odin ignore unknown (not a git repository)",
		});
	});

	it("uninspectable bot config parent (ENOTDIR when .greptile is a file) warns cleanly instead of crashing doctor", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(".greptile", "not a directory\n");
		repo.commit("track odin with .greptile file");
		const res = doctor(repo.dir);
		expect(res.exitCode).toBe(0);
		expect(res.envelope.status).toBe("ok");
		expect(res.envelope.verdict).toBe("acceptable");
		expect(res.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: unable to inspect .greptile/config.json (ENOTDIR)",
			detail: [
				".greptile/config.json: unable to inspect (ENOTDIR)",
				GREPTILE_HINT,
			],
		});

		// When another bot config is present and missing .odin/**, keep missing and uninspectable distinct.
		repo.put(
			".coderabbit.yaml",
			"reviews:\n  path_filters:\n    - '!dist/**'\n",
		);
		const both = doctor(repo.dir);
		expect(both.exitCode).toBe(0);
		expect(both.check("odin_ignore")).toEqual({
			id: "odin_ignore",
			status: "ok",
			summary:
				"1 tracked .odin/ file(s); warning: .coderabbit.yaml do not exclude .odin/**; unable to inspect .greptile/config.json (ENOTDIR)",
			detail: [
				".greptile/config.json: unable to inspect (ENOTDIR)",
				CODERABBIT_HINT,
				GREPTILE_HINT,
			],
		});
	});
});

describe("odin doctor: runners", () => {
	it("detected runners -> ok, each with its root and evidence", () => {
		const check = doctor(healthyRepo().dir).check("runners");
		expect(check.status).toBe("ok");
		expect(check.summary).toContain("vitest");
		expect(check.detail).toEqual([
			"vitest at .: package.json, node_modules/vitest/vitest.mjs",
		]);
	});

	it("no runner found -> unknown", () => {
		const repo = zooRepo();
		repo.put("README.md", "x\n");
		repo.commit("base");
		const check = doctor(repo.dir).check("runners");
		expect(check.status).toBe("unknown");
		expect(check.summary).toMatch(/no test runner/);
	});

	const NO_RUNNER =
		"no test runner found: Odin cannot name a runner for a re-proof";
	const NOT_FOUND =
		"but not found in node_modules or .venv: install the dependencies if that was not done";
	const NO_VENV =
		"no .venv/Scripts/python.exe or .venv/bin/python at the repository root";

	it.each([
		[
			"vitest in package.json",
			{ "package.json": '{ "devDependencies": { "vitest": "4" } }' },
			`vitest is in package.json ${NOT_FOUND} (no node_modules/vitest/vitest.mjs at the repository root)`,
		],
		[
			"jest in a package's package.json",
			{ "web/package.json": '{ "dependencies": { "jest": "30" } }' },
			`jest is in web/package.json ${NOT_FOUND} (no node_modules/jest/bin/jest.js in web or a folder above it)`,
		],
		[
			"pytest in a script's requirements",
			{ "scripts/requirements-dev.txt": "requests\npytest>=8\n" },
			`pytest is in scripts/requirements-dev.txt ${NOT_FOUND} (no .venv/Scripts/python.exe or .venv/bin/python in scripts or a folder above it)`,
		],
	])("%s but not found: said, no status changed", (_name, files, line) => {
		const repo = zooRepo(undefined, { longpaths: true });
		for (const [path, text] of Object.entries(files)) repo.put(path, text);
		repo.commit("base");
		const { check, exitCode } = doctor(repo.dir);
		expect(check("runners")).toEqual({
			id: "runners",
			status: "unknown",
			summary: NO_RUNNER,
			detail: [line],
		});
		expect(exitCode).toBe(0);
	});

	it("pytest in pyproject.toml is told the same way", () => {
		const repo = zooRepo();
		repo.put("pyproject.toml", '[dependency-groups]\ndev = ["pytest>=8"]\n');
		repo.commit("base");
		expect(doctor(repo.dir).check("runners")).toMatchObject({
			status: "unknown",
			detail: [`pytest is in pyproject.toml ${NOT_FOUND} (${NO_VENV})`],
		});
	});

	it.each([
		[
			"a fixture's package.json",
			{ "tests/fixtures/app/package.json": '{"dependencies":{"vitest":"4"}}' },
		],
		["a plugin of pytest", { "requirements.txt": "pytest-cov\n# pytest\n" }],
		["a package.json that is no object", { "package.json": "null" }],
	])("%s names no runner: still unknown", (_name, files) => {
		const repo = zooRepo();
		for (const [path, text] of Object.entries(files)) repo.put(path, text);
		repo.commit("base");
		expect(doctor(repo.dir).check("runners")).toMatchObject({
			status: "unknown",
			summary: NO_RUNNER,
		});
	});

	it("next to an installed runner, one that is not installed is told and changes no status", () => {
		const repo = healthyRepo();
		repo.put("requirements.txt", "pytest\n");
		const check = doctor(repo.dir).check("runners");
		expect(check.status).toBe("ok");
		expect(check.detail).toContain(
			`pytest is in requirements.txt ${NOT_FOUND} (${NO_VENV})`,
		);
	});

	it("a spec vitest and Playwright could both run -> problem, naming why", () => {
		const repo = healthyRepo();
		repo.put("playwright.config.ts", "export default {};\n");
		repo.put("node_modules/@playwright/test/cli.js", "");
		repo.put("e2e/home.spec.ts", "");
		const check = doctor(repo.dir).check("runners");
		expect(check.status).toBe("problem");
		expect(check.detail).toContain(
			"ambiguous: e2e/home.spec.ts: playwright.config.ts gives no testDir, and vitest can also run it",
		);
	});

	it("a runner the config names but that is not installed -> problem", () => {
		const repo = healthyRepo();
		repo.put(
			".odin/config.json",
			JSON.stringify({
				version: 1,
				runners: [{ match: "e2e/**", runner: "playwright", root: "." }],
			}),
		);
		const check = doctor(repo.dir).check("runners");
		expect(check.status).toBe("problem");
		expect(check.detail.join("\n")).toMatch(
			/playwright at \.: no node_modules\/@playwright\/test\/cli\.js/,
		);
	});

	it("an invalid .odin/config.json leaves the runners unknown, never ok", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", "[]");
		const check = doctor(repo.dir).check("runners");
		expect(check.status).toBe("unknown");
		expect(check.summary).toMatch(/\.odin\/config\.json is invalid/);
	});
});

describe("odin doctor: .odin/config.json", () => {
	it("absent -> ok, zero-config", () => {
		const check = doctor(healthyRepo().dir).check("config");
		expect(check.status).toBe("ok");
		expect(check.summary).toMatch(/zero-config/);
	});

	it("valid -> ok, each runner entry printed verbatim", () => {
		const repo = healthyRepo();
		const entry = { match: "tests/**", runner: "vitest", root: "." };
		repo.put(
			".odin/config.json",
			JSON.stringify({ version: 1, runners: [entry] }),
		);
		const check = doctor(repo.dir).check("config");
		expect(check.status).toBe("ok");
		expect(check.detail).toEqual([JSON.stringify(entry)]);
	});

	it.each([
		["not JSON", "{ nope", /\.odin\/config\.json: not valid JSON/],
		[
			"an unknown key",
			'{ "version": 1, "commands": ["rm -rf /"] }',
			/\.odin\/config\.json: unknown key "commands"/,
		],
		["another version", '{ "version": 2 }', /"version" must be 1/],
	])("%s -> problem, with the parser's message", (_name, text, message) => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", text);
		const { exitCode, check } = doctor(repo.dir);
		expect(check("config").status).toBe("problem");
		expect(check("config").summary).toMatch(message);
		expect(exitCode).toBe(1);
	});

	// W2a S4b: the parser's own error, not a copy of its link test in doctor.
	it("a link to a missing file -> problem, with the parser's message", (ctx) => {
		const repo = healthyRepo();
		const why = danglingLink(join(repo.dir, ".odin", "config.json"));
		if (why) ctx.skip(why);
		const { exitCode, check } = doctor(repo.dir);
		expect(check("config")).toEqual({
			id: "config",
			status: "problem",
			summary: ".odin/config.json: is a link to a missing file",
		});
		expect(exitCode).toBe(1);
	});

	// W2a S4c: a dangling `.odin` folder link is a problem too, never zero-config.
	it("a .odin folder that is a link to a missing folder -> problem", (ctx) => {
		const repo = healthyRepo();
		const why = danglingLink(join(repo.dir, ".odin"));
		if (why) ctx.skip(why);
		const { exitCode, check } = doctor(repo.dir);
		expect(check("config")).toEqual({
			id: "config",
			status: "problem",
			summary: ".odin/config.json: folder .odin is a link to a missing folder",
		});
		expect(exitCode).toBe(1);
	});
});

// AR A: `architecture.postgres_stats_env` names the variable that holds the Postgres URL
// of architectural-review's DB runtime evidence. Doctor says whether it is configured
// and set, as information on the config line, and names only the variable, never its
// value.
describe("odin doctor: architecture db stats", () => {
	const NAME = "ODIN_AR_TEST_PG_STATS_URL";
	const VALUE = "postgres://admin:hunter2@db.example:5432/app";
	afterEach(() => vi.unstubAllEnvs());

	const withStatsEnv = () => {
		const repo = healthyRepo();
		repo.put(
			".odin/config.json",
			JSON.stringify({
				version: 1,
				architecture: { postgres_stats_env: NAME },
			}),
		);
		return repo;
	};
	const configLine = (result) =>
		result.envelope.data.lines.find((line) => line.includes(" config: "));

	it("no config, or a config without the key -> not configured, ok", () => {
		const bare = doctor(healthyRepo().dir).check("config");
		expect(bare.status).toBe("ok");
		expect(bare.summary).toBe(
			"no .odin/config.json: zero-config, runners are detected; architecture db stats: not configured; maturity: standard (config)",
		);
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1 }');
		const check = doctor(repo.dir).check("config");
		expect(check.status).toBe("ok");
		expect(check.summary).toBe(
			".odin/config.json: 0 runner entries; architecture db stats: not configured; maturity: standard (config)",
		);
	});

	it("reprove.shadow is still read, and said to change nothing", () => {
		const repo = healthyRepo();
		repo.put(
			".odin/config.json",
			'{ "version": 1, "reprove": { "shadow": "two-sided" } }',
		);
		const check = doctor(repo.dir).check("config");
		expect(check.status).toBe("ok");
		expect(check.summary).toContain(
			"; reprove.shadow changes nothing any more: odin reprove-red always runs both halves, so it can go",
		);
	});

	it("configured and set -> configured, naming the variable, its value never shown", () => {
		vi.stubEnv(NAME, VALUE);
		const result = doctor(withStatsEnv().dir);
		expect(result.check("config")).toEqual({
			id: "config",
			status: "ok",
			summary: `.odin/config.json: 0 runner entries; architecture db stats: configured (${NAME}); maturity: standard (config)`,
		});
		expect(configLine(result)).toContain(
			`architecture db stats: configured (${NAME})`,
		);
		expect(result.exitCode).toBe(0);
		expect(JSON.stringify(result.envelope)).not.toContain("hunter2");
	});

	it.each([
		["not in the environment", undefined],
		["empty in the environment", ""],
	])(
		"configured but %s -> unavailable, ok, never a problem",
		(_what, value) => {
			vi.stubEnv(NAME, value);
			const result = doctor(withStatsEnv().dir);
			expect(result.check("config")).toEqual({
				id: "config",
				status: "ok",
				summary: `.odin/config.json: 0 runner entries; architecture db stats: unavailable (${NAME} is not set); maturity: standard (config)`,
			});
			expect(configLine(result)).toContain(
				`architecture db stats: unavailable (${NAME} is not set)`,
			);
			expect(result.exitCode).toBe(0);
		},
	);

	it("an invalid config gets no db stats line: the problem is the parser's message", () => {
		const repo = healthyRepo();
		repo.put(
			".odin/config.json",
			JSON.stringify({
				version: 1,
				architecture: { postgres_stats_env: VALUE },
			}),
		);
		const check = doctor(repo.dir).check("config");
		expect(check.status).toBe("problem");
		expect(check.summary).not.toContain("architecture db stats");
		expect(check.summary).not.toContain("hunter2");
	});
});

// W4h A: the config line names the maturity the config sets. W4 fix 1 A removed the
// prototype relaxation of the commit gate, so no git config key adds a line.
describe("odin doctor: maturity (W4h A)", () => {
	it("the config's maturity is on the config line", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1, "maturity": "production" }');
		const check = doctor(repo.dir).check("config");
		expect(check.status).toBe("ok");
		expect(check.summary).toContain("; maturity: production (config)");
		expect(check.summary).not.toContain("relaxation");
	});

	it("W4 fix 1 A: git config odin.maturity=prototype in this clone adds nothing", () => {
		const repo = healthyRepo();
		repo.git("config", "odin.maturity", "prototype");
		const result = doctor(repo.dir);
		expect(result.check("config").status).toBe("ok");
		expect(result.check("config").summary).toBe(
			"no .odin/config.json: zero-config, runners are detected; architecture db stats: not configured; maturity: standard (config)",
		);
	});

	it("a maturity of prototype in the JSON file adds no relaxation line", () => {
		const repo = healthyRepo();
		repo.put(".odin/config.json", '{ "version": 1, "maturity": "prototype" }');
		const summary = doctor(repo.dir).check("config").summary;
		expect(summary).toContain("maturity: prototype (config)");
		expect(summary).not.toContain("relaxation");
	});
});

describe("odin doctor: python", () => {
	it("no Python tests or manifests -> ok, nothing to check", () => {
		const check = doctor(healthyRepo().dir).check("python");
		expect(check.status).toBe("ok");
		expect(check.summary).toMatch(/no Python/);
	});

	it("a Python project with no .venv -> problem", () => {
		const repo = pythonRepo();
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status).toBe("problem");
		expect(check.detail.join("\n")).toMatch(
			/\.: no \.venv\/Scripts\/python\.exe or \.venv\/bin\/python/,
		);
	});

	it("a venv whose editable install points inside the repository -> ok", () => {
		const repo = pythonRepo();
		fakeVenv(repo, {
			"_virtualenv.pth": "import _virtualenv",
			"demo.pth": `${join(repo.dir, "src")}\n`,
		});
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("ok");
		expect(check.detail.join("\n")).toMatch(/1 editable path/);
	});

	it("a .pth path outside the repository -> problem, naming the file and the path", () => {
		const elsewhere = zooFolder("odin-elsewhere-");
		const repo = pythonRepo();
		fakeVenv(repo, { "demo.pth": `# a comment\n\n${elsewhere}\n` });
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status).toBe("problem");
		expect(check.detail.join("\n")).toContain(
			`demo.pth points outside the repository: ${elsewhere}`,
		);
	});

	it("a setuptools finder mapping outside the repository -> problem", () => {
		const elsewhere = zooFolder("odin-elsewhere-");
		const repo = pythonRepo();
		const mapped = join(elsewhere, "src", "demo");
		fakeVenv(repo, {
			"__editable__.demo-0.1.0.pth":
				"import __editable___demo_0_1_0_finder; __editable___demo_0_1_0_finder.install()\n",
			"__editable___demo_0_1_0_finder.py": `MAPPING: dict[str, str] = {'demo': ${pyString(mapped)}}\n`,
		});
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("problem");
		expect(check.detail.join("\n")).toContain(mapped);
	});

	it.each([
		[
			"a finder whose targets cannot be read",
			{ "__editable___demo_finder.py": "def install(): pass\n" },
		],
		[
			"a finder MAPPING whose entries cannot be read (W2a S4b)",
			{
				"__editable___demo_finder.py":
					"MAPPING: dict[str, str] = {'demo': os.path.join(HERE, 'src')}\n",
			},
		],
		["a venv with no site-packages folder", null],
	])("%s -> unknown, never ok", (_name, site) => {
		const repo = pythonRepo();
		fakeVenv(repo, site);
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("unknown");
	});

	// W2a S4c (degrade-distinguishes-broken): a map_module call whose path is code is
	// never dropped beside a readable one, so the readable in-repo path alone is not ok.
	it("a hatchling finder with one literal and one dynamic map_module call -> unknown, never ok", () => {
		const repo = pythonRepo();
		const inside = join(repo.dir, "src", "demo", "__init__.py");
		fakeVenv(repo, {
			"_editable_impl_demo.py": `map_module('demo', ${pyString(inside)})\nmap_module('other', os.path.join(HERE, 'other.py'))\n`,
		});
		repo.commit("base");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("unknown");
	});

	// W2a S4b: a fixture or mock folder holds test data, not a Python project to set up.
	it("a Python fixture project under tests/fixtures (Odin's own shape) -> ok, the folder listed as not checked", () => {
		const repo = healthyRepo();
		repo.put(
			"tests/fixtures/pytest-sample/pyproject.toml",
			'[project]\nname = "sample"\n',
		);
		repo.put("tests/fixtures/pytest-sample/src/sample/__init__.py", "");
		repo.put(
			"tests/fixtures/pytest-sample/tests/test_ok.py",
			"def test_x():\n    pass\n",
		);
		repo.commit("fixture");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("ok");
		expect(check.summary).toBe(
			"no Python tests or manifests outside fixture folders",
		);
		expect(check.detail).toEqual([
			"tests/fixtures: fixture folder, not checked",
		]);
	});

	it("a Python test file alone under fixtures/ -> ok, no check of a root project", () => {
		const repo = healthyRepo();
		repo.put("fixtures/py/tests/test_ok.py", "def test_x():\n    pass\n");
		repo.put("src/__mocks__/test_fake.py", "def test_y():\n    pass\n");
		repo.commit("fixture");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("ok");
		expect(check.detail).toEqual([
			"fixtures: fixture folder, not checked",
			"src/__mocks__: fixture folder, not checked",
		]);
	});

	it("a real e2e/pyproject.toml subproject is still checked, beside a skipped fixture", () => {
		const repo = healthyRepo();
		repo.put("e2e/pyproject.toml", '[project]\nname = "e2e"\n');
		repo.put("e2e/tests/test_login.py", "def test_x():\n    pass\n");
		repo.put("tests/fixtures/py/pyproject.toml", '[project]\nname = "x"\n');
		repo.commit("e2e");
		const check = doctor(repo.dir).check("python");
		expect(check.status, JSON.stringify(check)).toBe("problem");
		expect(check.detail).toEqual([
			expect.stringMatching(/^e2e: no \.venv\/Scripts\/python\.exe/),
			"tests/fixtures: fixture folder, not checked",
		]);
	});

	const TOOLCHAIN = pythonToolchain();
	it(
		"a real uv editable install of the repository's own src -> ok",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			const { repo } = uvSlice({
				name: "ledger",
				editable: true,
				slice: { "tests/test_ledger.py": "def test_x():\n    pass\n" },
			});
			const check = doctor(repo.dir).check("python");
			expect(check.status, JSON.stringify(check)).toBe("ok");
		},
		ZOO_TIMEOUT * 3,
	);
});

describe("odin doctor: .odin-lanes.json", () => {
	it("absent -> ok, the default limits", () => {
		const check = doctor(healthyRepo().dir).check("lanes");
		expect(check.status).toBe("ok");
		expect(check.summary).toMatch(/default/);
	});

	it("valid -> ok, the limits it sets", () => {
		const repo = healthyRepo();
		repo.put(".odin-lanes.json", '{ "fast": { "maxLines": 80 } }\n');
		const check = doctor(repo.dir).check("lanes");
		expect(check.status).toBe("ok");
		expect(check.summary).toContain(".odin-lanes.json");
		expect(check.summary).toContain("80 lines");
	});

	it("invalid -> problem, with the loader's message", () => {
		const repo = healthyRepo();
		repo.put(".odin-lanes.json", '{ "fast": { "maxLines": -1 } }\n');
		const { exitCode, check } = doctor(repo.dir);
		expect(check("lanes").status).toBe("problem");
		expect(check("lanes").summary).toMatch(
			/\.odin-lanes\.json: fast\.maxLines is not a non-negative integer/,
		);
		expect(exitCode).toBe(1);
	});

	// S4-4 (coverage): a lane file that is a link to a missing file is a problem, never
	// the defaults; the compat lanes file too (LANE_CONFIG_FILES: the new name first).
	it.each(LANE_CONFIG_FILES)(
		"%s as a link to a missing file -> problem",
		(name, ctx) => {
			const repo = healthyRepo();
			const why = danglingLink(join(repo.dir, name));
			if (why) ctx.skip(why);
			const { exitCode, check } = doctor(repo.dir);
			expect(check("lanes").status).toBe("problem");
			expect(check("lanes").summary).toContain(name);
			expect(check("lanes").summary).not.toMatch(/default/);
			expect(exitCode).toBe(1);
		},
	);
});

/** `text` as a Python string literal the way repr writes a Windows path. */
const pyString = (text) => `'${text.replaceAll("\\", "\\\\")}'`;

/** Every entry below `dir` (links not followed): path, kind, size and mtime. */
const tree = (dir) => {
	const out = [];
	const walk = (at) => {
		for (const name of readdirSync(at).sort()) {
			const path = join(at, name);
			const stat = lstatSync(path);
			out.push(
				`${path} ${stat.isDirectory() ? "d" : stat.size} ${stat.mtimeMs}`,
			);
			if (stat.isDirectory() && !stat.isSymbolicLink()) walk(path);
		}
	};
	walk(dir);
	return out;
};

describe("odin doctor writes nothing", () => {
	it("the repository, its git folder and every file are the same after a run", () => {
		const repo = pythonRepo();
		linkVitest(repo);
		repo.put("package.json", "{}\n");
		fakeVenv(repo, { "demo.pth": `${join(repo.dir, "src")}\n` });
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		repo.put(".odin-lanes.json", '{ "fast": { "maxFiles": 3 } }\n');
		repo.commit("base");
		repo.put("untracked.txt", "x\n");
		// The git snapshot runs `git status`, which may refresh the index itself, so the
		// file tree is taken after it and right around the doctor run alone.
		const git = repo.snapshot();
		const files = tree(repo.dir);
		const { envelope } = doctor(repo.dir);
		expect(envelope.status).toBe("ok");
		expect(tree(repo.dir)).toEqual(files);
		expect(repo.snapshot()).toEqual(git);
		expect(existsSync(join(repo.dir, ".odin", "evidence"))).toBe(false);
	});
});

describe("odin doctor through bin/odin", () => {
	it(
		"--schema prints the envelope schema, which the ok and the broken envelopes satisfy",
		() => {
			const dir = healthyRepo().dir;
			const schemaRun = odinIn(dir, ["doctor", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.envelope();
			const ok = odinIn(dir, ["doctor"]);
			expect(ok.status).toBe(0);
			expect(validate(ok.envelope(), schema)).toEqual([]);
			const problem = healthyRepo();
			problem.put(".odin-lanes.json", "nope");
			const judged = odinIn(problem.dir, ["doctor"]);
			expect(judged.status).toBe(1);
			expect(validate(judged.envelope(), schema)).toEqual([]);
			const broken = odinIn(dir, ["doctor", "extra"]);
			expect(broken.status).toBe(2);
			expect(validate(broken.envelope(), schema)).toEqual([]);
		},
		ZOO_TIMEOUT,
	);

	it(
		"--help lists doctor",
		() => {
			const help = odinIn(healthyRepo().dir, ["--help"]).envelope();
			expect(help.data.commands.map((c) => c.name)).toContain("doctor");
		},
		ZOO_TIMEOUT,
	);
});

describe("odin doctor: the root", () => {
	it("data.root is the repository's top folder, from a subfolder too", () => {
		const repo = healthyRepo();
		const sub = join(repo.dir, "tests");
		expect(doctor(sub).envelope.data.root).toBe(realPath(repo.dir));
	});
});
