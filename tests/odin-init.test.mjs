// tests/odin-init.test.mjs: `odin init [--profile solo|team] [--write]`, the setup command
// a developer runs first. It is a dry run by default: a contract-1 envelope whose
// `data.changes` holds, per file, the action (create, update or none) and the unified
// diff of the exact text before and after; `--write` applies exactly those changes, each
// file written whole, and a second `--write` reports every change as none. A call that
// cannot run (not a git repository, a bad flag) is broken, exit 2.
//
// Every case runs in a temp git repository (the fixture zoo) with git's global and
// system config switched off, so the real global config is never read or touched.

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readlinkSync,
	rmdirSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";

beforeEach(() => {
	const empty = join(zooFolder("odin-init-gitconfig-"), "global.gitconfig");
	writeFileSync(empty, "");
	vi.stubEnv("GIT_CONFIG_GLOBAL", empty);
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	// Git's default place for the user's own ignore file, which the team profile reads.
	vi.stubEnv("XDG_CONFIG_HOME", zooFolder("odin-init-xdg-"));
});
afterEach(() => {
	vi.unstubAllEnvs();
	cleanupZoo();
});

/** `odin init ...args` run in-process in `cwd`: exit code and envelope. */
const init = (cwd, args = []) => {
	const { text, exitCode } = runCli(["init", ...args], { cwd });
	return { exitCode, env: JSON.parse(text) };
};

const initSchema = () =>
	JSON.parse(runCli(["init", "--schema"], { cwd: zooFolder() }).text);

/** A committed repository with one file, so HEAD exists. */
const baseRepo = () => {
	const repo = zooRepo();
	repo.put("README.md", "demo\n");
	repo.commit("base");
	return repo;
};

/** The config init proposes with no config file, in either profile, and its text. */
const PROPOSED = { $schema: "./config.schema.json", version: 1 };
const PROPOSED_TEXT =
	'{\n\t"$schema": "./config.schema.json",\n\t"version": 1\n}\n';

const byPath = (changes) =>
	Object.fromEntries(changes.map((change) => [change.path, change]));

describe("odin init: a dry run by default", () => {
	it("plans its changes, writes nothing, exit 0 acceptable, the envelope valid", () => {
		const repo = baseRepo();
		const before = repo.snapshot();
		const { exitCode, env } = init(repo.dir);
		expect(exitCode).toBe(0);
		expect(env.status).toBe("ok");
		expect(env.verdict).toBe("acceptable");
		expect(validate(env, initSchema())).toEqual([]);
		expect(env.data.profile).toBe("solo");
		const changes = byPath(env.data.changes);
		expect(changes[".git/info/exclude"].action).toMatch(/^(create|update)$/);
		expect(changes[".odin/config.json"]).toEqual({
			path: ".odin/config.json",
			action: "create",
			diff: [
				"--- /dev/null",
				"+++ b/.odin/config.json",
				"@@ -0,0 +1,4 @@",
				"+{",
				'+\t"$schema": "./config.schema.json",',
				'+\t"version": 1',
				"+}",
				"",
			].join("\n"),
		});
		expect(env.data.config).toEqual(PROPOSED);
		expect(typeof env.data.next).toBe("string");
		expect(typeof env.data.note).toBe("string");
		expect(existsSync(join(repo.dir, ".odin"))).toBe(false);
		expect(repo.snapshot()).toEqual(before);
	});

	it("with no --profile, solo is the default and the result says how to choose team", () => {
		const { env } = init(baseRepo().dir);
		expect(env.data.profile).toBe("solo");
		expect(env.summary).toContain("--profile team");
	});

	it("an update's diff is the exact text before and after, with context", () => {
		const repo = baseRepo();
		const exclude = join(repo.dir, ".git", "info", "exclude");
		writeFileSync(exclude, "# local\n*.log\n");
		const { env } = init(repo.dir);
		expect(byPath(env.data.changes)[".git/info/exclude"]).toEqual({
			path: ".git/info/exclude",
			action: "update",
			diff: [
				"--- a/.git/info/exclude",
				"+++ b/.git/info/exclude",
				"@@ -1,2 +1,3 @@",
				" # local",
				" *.log",
				"+.odin/",
				"",
			].join("\n"),
		});
	});

	it("a file with no final newline gets one before the added line, and the diff says so", () => {
		const repo = baseRepo();
		writeFileSync(join(repo.dir, ".git", "info", "exclude"), "*.log");
		const { env } = init(repo.dir);
		expect(byPath(env.data.changes)[".git/info/exclude"].diff).toBe(
			[
				"--- a/.git/info/exclude",
				"+++ b/.git/info/exclude",
				"@@ -1,1 +1,2 @@",
				"-*.log",
				"\\ No newline at end of file",
				"+*.log",
				"+.odin/",
				"",
			].join("\n"),
		);
	});
});

describe("odin init --write", () => {
	it("applies exactly the planned changes and reports the same changes", () => {
		const repo = baseRepo();
		const planned = init(repo.dir).env.data.changes;
		const { exitCode, env } = init(repo.dir, ["--write"]);
		expect(exitCode).toBe(0);
		expect(env.verdict).toBe("acceptable");
		expect(env.data.changes).toEqual(planned);
		expect(repo.read(".odin/config.json")).toBe(PROPOSED_TEXT);
		expect(repo.read(".git/info/exclude").split("\n")).toContain(".odin/");
	});

	it("is idempotent: a second --write, and a dry run after it, report every change as none", () => {
		const repo = baseRepo();
		init(repo.dir, ["--write"]);
		const exclude = repo.read(".git/info/exclude");
		for (const args of [["--write"], []]) {
			const { exitCode, env } = init(repo.dir, args);
			expect(exitCode).toBe(0);
			expect(env.data.changes.length).toBeGreaterThan(0);
			for (const change of env.data.changes) {
				expect(change.action).toBe("none");
				expect(change.diff).toBe("");
			}
		}
		expect(repo.read(".git/info/exclude")).toBe(exclude);
	});

	it("a written config that the parser rejects is broken, never ok", () => {
		const repo = baseRepo();
		repo.put(".odin/config.json", '{ "version": 1, "nope": true }\n');
		const { exitCode, env } = init(repo.dir, ["--write"]);
		expect(exitCode).toBe(2);
		expect(env.status).toBe("broken");
		expect(env.summary).toContain('unknown key "nope"');
	});
});

const SOLO_NOTE =
	"Solo: .odin/ is ignored for this clone only (all its worktrees), through .git/info/exclude. Teammates will not see this rule. Standing decisions under .odin/decisions/ stay local too.";

describe("odin init: the solo profile", () => {
	it("adds .odin/ to the exclude file git names, never touching .gitignore", () => {
		const repo = baseRepo();
		repo.put(".gitignore", "node_modules/\n");
		const { env } = init(repo.dir, ["--profile", "solo", "--write"]);
		expect(env.data.profile_note).toBe(SOLO_NOTE);
		expect(env.data.changes.map((change) => change.path)).not.toContain(
			".gitignore",
		);
		expect(repo.read(".gitignore")).toBe("node_modules/\n");
		expect(repo.read(".git/info/exclude").split("\n")).toContain(".odin/");
		expect(repo.git("check-ignore", ".odin/config.json")).toBe(
			".odin/config.json",
		);
	});

	it("an equal .odin/ line already there: no change", () => {
		const repo = baseRepo();
		repo.put(".git/info/exclude", "*.log\n.odin/\n");
		const { env } = init(repo.dir);
		expect(byPath(env.data.changes)[".git/info/exclude"].action).toBe("none");
	});

	it("CR6: .odin/ then !.odin/: git does not ignore .odin/, so .odin/ is added again, and a rerun is none", () => {
		const repo = baseRepo();
		repo.put(".git/info/exclude", ".odin/\n!.odin/\n");
		const { env } = init(repo.dir, ["--write"]);
		expect(env.verdict).toBe("acceptable");
		expect(repo.read(".git/info/exclude")).toBe(".odin/\n!.odin/\n.odin/\n");
		expect(repo.git("check-ignore", ".odin/x")).toBe(".odin/x");
		const again = byPath(init(repo.dir).env.data.changes);
		expect(again[".git/info/exclude"].action).toBe("none");
	});

	it("a rule git already applies is left as written, though it is not the .odin/ line", () => {
		const repo = baseRepo();
		repo.put(".git/info/exclude", "/.odin\n");
		const { env } = init(repo.dir);
		expect(byPath(env.data.changes)[".git/info/exclude"].action).toBe("none");
	});

	it("a .gitignore negation the exclude file cannot override: a diagnostic and verdict uncertain, never success", () => {
		const repo = baseRepo();
		repo.put(".gitignore", "!.odin/\n");
		const { exitCode, env } = init(repo.dir);
		expect(exitCode).toBe(0);
		expect(env.verdict).toBe("uncertain");
		expect(env.diagnostics.join("\n")).toContain(
			".git/info/exclude: git still does not ignore .odin/",
		);
		expect(env.summary).toContain("the ignore rule does not take effect");
	});

	it("in a linked worktree, the clone's shared exclude file, named by its path", () => {
		const repo = baseRepo();
		const tree = join(zooFolder(), "wt");
		repo.git("worktree", "add", "-q", tree, "-b", "side");
		const { env } = init(tree, ["--write"]);
		const exclude = join(repo.dir, ".git", "info", "exclude");
		expect(env.data.changes[0].path).toBe(exclude.replaceAll("\\", "/"));
		expect(repo.read(".git/info/exclude").split("\n")).toContain(".odin/");
	});
});

describe("odin init: the team profile", () => {
	const team = (gitignore) => {
		const repo = baseRepo();
		if (gitignore !== undefined) repo.put(".gitignore", gitignore);
		const { env } = init(repo.dir, ["--profile", "team", "--write"]);
		return { repo, env, change: byPath(env.data.changes)[".gitignore"] };
	};

	const KEEP =
		"!.odin/config.json\n!.odin/config.schema.json\n!.odin/decisions/\n!.odin/ratchets.json\n!.odin/rules/\n!.odin/lessons/\n";
	/** The files team shares: the config, its schema, the standing decisions and the
	    ratchet baselines. */
	const SHARED = [
		".odin/config.json",
		".odin/config.schema.json",
		".odin/decisions/example.md",
		".odin/decisions/log/2026-01-01-x.md",
		".odin/ratchets.json",
		".odin/rules/no-eval.yml",
		".odin/rules/tests/no-eval-test.yml",
		".odin/lessons/no-fs-in-handlers.md",
	];
	const TEAM_NOTE =
		"Team: .odin/ is ignored through .gitignore, except .odin/config.json, its schema, the standing decisions under .odin/decisions/, the ratchet baselines in .odin/ratchets.json, the ratchet rules under .odin/rules/ and the Defect Memory lessons under .odin/lessons/, which are committed and shared with teammates.";

	it("W4g: the ratchet baseline .odin/ratchets.json stays tracked", () => {
		const { repo } = team(undefined);
		expect(repo.git("check-ignore", "-q", ".odin/x.json")).toBe("");
		expect(() =>
			repo.git("check-ignore", "-q", ".odin/ratchets.json"),
		).toThrow();
	});

	it("R4: the rule files and selftests under .odin/rules/ stay tracked", () => {
		const { repo } = team(undefined);
		for (const kept of [
			".odin/rules/no-eval.yml",
			".odin/rules/tests/no-eval-test.yml",
		])
			expect(() => repo.git("check-ignore", "-q", kept), kept).toThrow();
	});

	it("no .gitignore: creates it with the five lines, in order", () => {
		const { repo, env, change } = team(undefined);
		expect(change.action).toBe("create");
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}`);
		expect(env.data.profile_note).toBe(TEAM_NOTE);
		expect(env.data.changes.map((c) => c.path)).not.toContain(
			".git/info/exclude",
		);
	});

	it("a .odin/ line: rewritten in place, the negations right after it, every other line kept", () => {
		const { repo, change } = team("node_modules/\n.odin/\ndist/\n");
		expect(change.action).toBe("update");
		expect(repo.read(".gitignore")).toBe(
			`node_modules/\n.odin/*\n${KEEP}dist/\n`,
		);
		expect(repo.git("check-ignore", "-q", ".odin/x.json")).toBe("");
		for (const kept of SHARED)
			expect(() => repo.git("check-ignore", "-q", kept), kept).toThrow();
	});

	it.each([
		["/.odin/", "/.odin/\nbuild/\n"],
		[".odin", ".odin\nbuild/\n"],
	])("a %s line: rewritten in place to .odin/*", (_, text) => {
		const { repo } = team(text);
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}build/\n`);
	});

	it("no .odin line: all five added at the end", () => {
		const { repo } = team("node_modules/\n");
		expect(repo.read(".gitignore")).toBe(`node_modules/\n.odin/*\n${KEEP}`);
	});

	it(".odin/* without the negations: both added right after it", () => {
		const { repo } = team(".odin/*\nbuild/\n");
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}build/\n`);
	});

	it("the config negation without the schema one: the schema line added right after it", () => {
		const { repo } = team(".odin/*\n!.odin/config.json\nbuild/\n");
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}build/\n`);
	});

	it("already correct: no change", () => {
		const { change } = team(`a\n.odin/*\n${KEEP}b\n`);
		expect(change).toEqual({ path: ".gitignore", action: "none", diff: "" });
	});

	it("odin#25: an earlier team block of three lines: the decisions line added right after it", () => {
		const { repo } = team(
			".odin/*\n!.odin/config.json\n!.odin/config.schema.json\nbuild/\n",
		);
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}build/\n`);
	});

	it("odin#25: a hand-added !.odin/decisions/ after the earlier block is kept, the ratchets line after it", () => {
		const hand =
			".odin/*\n!.odin/config.json\n!.odin/config.schema.json\n# shared\n!.odin/decisions/\n";
		const { repo, change } = team(hand);
		expect(change.action).toBe("update");
		expect(repo.read(".gitignore")).toBe(
			`${hand}!.odin/ratchets.json\n!.odin/rules/\n!.odin/lessons/\n`,
		);
		expect(
			team(`${hand}!.odin/ratchets.json\n!.odin/rules/\n!.odin/lessons/\n`)
				.change,
		).toEqual({
			path: ".gitignore",
			action: "none",
			diff: "",
		});
	});

	it("odin#25: a hand-added !.odin/decisions/ before the config negation is kept, never duplicated", () => {
		const { repo } = team(".odin/*\n!.odin/decisions/\n!.odin/config.json\n");
		expect(repo.read(".gitignore")).toBe(
			".odin/*\n!.odin/decisions/\n!.odin/config.json\n!.odin/config.schema.json\n!.odin/ratchets.json\n!.odin/rules/\n!.odin/lessons/\n",
		);
	});

	it("W4g: an earlier four-line block: the ratchets line added right after it", () => {
		const { repo } = team(
			".odin/*\n!.odin/config.json\n!.odin/config.schema.json\n!.odin/decisions/\nbuild/\n",
		);
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}build/\n`);
	});

	/** git ignores `.odin/x` and none of the shared files, and a rerun changes nothing. */
	const expectShared = (repo) => {
		expect(repo.git("check-ignore", "-q", ".odin/x.json")).toBe("");
		for (const kept of SHARED)
			expect(() => repo.git("check-ignore", "-q", kept), kept).toThrow();
		const again = init(repo.dir, ["--profile", "team"]).env;
		expect(again.verdict).toBe("acceptable");
		expect(byPath(again.data.changes)[".gitignore"].action).toBe("none");
	};

	const BLOCK = `!/.odin/\n.odin/*\n${KEEP}`;

	it("CR7: .* before it: the folder is re-included by the block at the end", () => {
		const { repo, env } = team(".*\n");
		expect(env.verdict).toBe("acceptable");
		expect(repo.read(".gitignore")).toBe(`.*\n${BLOCK}`);
		expectShared(repo);
	});

	it("CR8: *.json after it: the block goes at the end, after the exclusion", () => {
		const { repo, env } = team(`.odin/*\n${KEEP}*.json\n`);
		expect(env.verdict).toBe("acceptable");
		expect(repo.read(".gitignore")).toBe(`.odin/*\n${KEEP}*.json\n${BLOCK}`);
		expectShared(repo);
	});

	it("R4: the Defect Memory lessons under .odin/lessons/ stay tracked", () => {
		const { repo } = team(undefined);
		expect(() =>
			repo.git("check-ignore", "-q", ".odin/lessons/no-fs-in-handlers.md"),
		).toThrow();
	});

	it("R4: *.md after it: git still ignores the lessons, which init says, never acceptable", () => {
		const { env } = team(`.odin/*\n${KEEP}*.md\n`);
		expect(env.verdict).toBe("uncertain");
		expect(env.diagnostics.join("\n")).toContain(".odin/lessons/x.md");
	});

	it("R4: *.yml after it: git still ignores the rule files, which init says, never acceptable", () => {
		const { env } = team(`.odin/*\n${KEEP}*.yml\n`);
		expect(env.verdict).toBe("uncertain");
		expect(env.diagnostics.join("\n")).toContain(".odin/rules/x.yml");
	});

	it("a rule git already applies is left as written, though not in the planned form", () => {
		const { change } = team(
			`.odin/**\n${KEEP}!.odin/decisions/**\n!.odin/rules/**\n!.odin/lessons/**\n`,
		);
		expect(change).toEqual({ path: ".gitignore", action: "none", diff: "" });
	});

	it("a CRLF file keeps CRLF", () => {
		const { repo } = team("node_modules/\r\n.odin/\r\n");
		expect(repo.read(".gitignore")).toBe(
			"node_modules/\r\n.odin/*\r\n!.odin/config.json\r\n!.odin/config.schema.json\r\n!.odin/decisions/\r\n!.odin/ratchets.json\r\n!.odin/rules/\r\n!.odin/lessons/\r\n",
		);
	});

	/** A repository whose exclude file is `exclude`, and `odin init --profile team` in it. */
	const switching = (exclude) => {
		const repo = baseRepo();
		repo.put(".git/info/exclude", exclude);
		const run = (...args) => init(repo.dir, ["--profile", "team", ...args]).env;
		return { repo, run };
	};

	it("from solo: the plan shows the .odin/ line leaving the exclude file, and a dry run writes nothing", () => {
		const { repo, run } = switching("# mine\n*.log\n.odin/\n");
		const env = run();
		expect(env.verdict).toBe("acceptable");
		expect(byPath(env.data.changes)[".git/info/exclude"]).toEqual({
			path: ".git/info/exclude",
			action: "update",
			diff: [
				"--- a/.git/info/exclude",
				"+++ b/.git/info/exclude",
				"@@ -1,3 +1,2 @@",
				" # mine",
				" *.log",
				"-.odin/",
				"",
			].join("\n"),
		});
		expect(env.diagnostics.join("\n")).toContain(
			".git/info/exclude: removes the line `.odin/`",
		);
		expect(repo.read(".git/info/exclude")).toBe("# mine\n*.log\n.odin/\n");
	});

	it("from solo with --write: git shares the config, and a second run changes nothing", () => {
		const repo = baseRepo();
		init(repo.dir, ["--write"]);
		const env = init(repo.dir, ["--profile", "team", "--write"]).env;
		expect(env.verdict).toBe("acceptable");
		expectShared(repo);
		repo.git("add", ".odin/config.json");
		const again = init(repo.dir, ["--profile", "team", "--write"]).env;
		expect(again.verdict).toBe("acceptable");
		expect(again.data.changes.map((c) => c.action)).toEqual([
			"none",
			"none",
			"none",
		]);
	});

	it("an exclude line that leaves the shared files alone is kept, with nothing said", () => {
		const { repo, run } = switching(".odin/*\n");
		const env = run("--write");
		expect(env.data.changes.map((c) => c.path)).not.toContain(
			".git/info/exclude",
		);
		expect(repo.read(".git/info/exclude")).toBe(".odin/*\n");
		expectShared(repo);
	});

	it("a wider exclude line of the user's own is never removed: uncertain, on every run", () => {
		const { repo, run } = switching(".*\n");
		for (const args of [["--write"], []]) {
			const env = run(...args);
			expect(env.verdict).toBe("uncertain");
			const said = env.diagnostics.join("\n");
			expect(said).toContain(
				".git/info/exclude: git still ignores .odin/config.json",
			);
			expect(said).toContain("the line `.*` in .git/info/exclude");
			expect(said).toContain("remove that line or make it narrower");
		}
		expect(repo.read(".git/info/exclude")).toBe(".*\n");
	});

	it("the removal says what it means for a branch without the new .gitignore", () => {
		const { run } = switching(".odin/\n");
		const said = run().diagnostics.join("\n");
		expect(said).toContain("without this .gitignore");
		expect(said).toContain("other worktrees");
		expect(said).toContain("`git add -A` there would take");
	});

	/** Makes `text` the user's own ignore file: named by core.excludesFile, or in git's
	    default place. */
	const USER_FILE = {
		"core.excludesFile": (text) => {
			const dir = zooFolder("odin-init-user-");
			writeFileSync(join(dir, "ignore"), text);
			const file = join(dir, "ignore").replaceAll("\\", "/");
			writeFileSync(
				join(dir, "gitconfig"),
				`[core]\n\texcludesFile = "${file}"\n`,
			);
			vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"));
		},
		"the default place": (text) => {
			const dir = zooFolder("odin-init-user-");
			mkdirSync(join(dir, "git"));
			writeFileSync(join(dir, "git", "ignore"), text);
			vi.stubEnv("XDG_CONFIG_HOME", dir);
		},
	};

	it.each(Object.keys(USER_FILE))(
		"the user's own ignore file (%s) hides .odin/: the project's .gitignore wins",
		(place) => {
			USER_FILE[place](".odin/\n");
			const { repo, env } = team(undefined);
			expect(env.verdict).toBe("acceptable");
			expect(repo.read(".gitignore")).toBe(BLOCK);
			expectShared(repo);
		},
	);

	it("a line of the user's own file that no .gitignore can undo is named, and a second run changes nothing", () => {
		USER_FILE["core.excludesFile"]("*.yml\n");
		const { repo, env } = team(undefined);
		expect(env.verdict).toBe("uncertain");
		const said = env.diagnostics.join("\n");
		expect(said).toContain("the line `*.yml` in ");
		expect(said).toContain("/ignore");
		const written = repo.read(".gitignore");
		expect(init(repo.dir, ["--profile", "team", "--write"]).env.verdict).toBe(
			"uncertain",
		);
		expect(repo.read(".gitignore")).toBe(written);
	});
});

const schemaText = () =>
	`${JSON.stringify(
		JSON.parse(runCli(["config", "schema"], { cwd: zooFolder() }).text).data
			.schema,
		null,
		"\t",
	)}\n`;

/** A repository where vitest and Playwright could both run e2e/home.spec.ts. */
const ambiguousRepo = () => {
	const repo = zooRepo();
	repo.put("package.json", '{ "name": "app", "type": "module" }\n');
	linkVitest(repo);
	repo.put("playwright.config.ts", "export default {};\n");
	repo.put("node_modules/@playwright/test/cli.js", "");
	repo.put("e2e/home.spec.ts", "");
	repo.commit("base");
	return repo;
};

describe("odin init: the config it plans", () => {
	it("solo, no config: $schema points at the schema file written beside it, so editors suggest settings", () => {
		const repo = baseRepo();
		const { env } = init(repo.dir, ["--write"]);
		expect(env.data.config).toEqual(PROPOSED);
		expect(byPath(env.data.changes)[".odin/config.schema.json"].action).toBe(
			"create",
		);
		expect(repo.read(".odin/config.schema.json")).toBe(schemaText());
		expect(repo.read(".odin/config.json")).toBe(PROPOSED_TEXT);
		const again = init(repo.dir).env.data.changes;
		expect(again.every((c) => c.action === "none")).toBe(true);
	});

	it("solo, an existing config without $schema: $schema added first, every other key kept in its order", () => {
		const repo = baseRepo();
		repo.put(
			".odin/config.json",
			'{"version":1,"seam_fit":{"max_areas":3},"maturity":"production"}',
		);
		const { env } = init(repo.dir, ["--write"]);
		expect(Object.keys(env.data.config)).toEqual([
			"$schema",
			"version",
			"seam_fit",
			"maturity",
		]);
		expect(JSON.parse(repo.read(".odin/config.json"))).toEqual({
			$schema: "./config.schema.json",
			version: 1,
			seam_fit: { max_areas: 3 },
			maturity: "production",
		});
		expect(repo.read(".odin/config.schema.json")).toBe(schemaText());
	});

	it("team, no config: $schema points at the schema file written beside it", () => {
		const repo = baseRepo();
		const { env } = init(repo.dir, ["--profile", "team", "--write"]);
		expect(env.data.config).toEqual({
			$schema: "./config.schema.json",
			version: 1,
		});
		expect(Object.keys(env.data.config)).toEqual(["$schema", "version"]);
		expect(byPath(env.data.changes)[".odin/config.schema.json"].action).toBe(
			"create",
		);
		expect(repo.read(".odin/config.schema.json")).toBe(schemaText());
		expect(repo.read(".odin/config.json")).toBe(
			'{\n\t"$schema": "./config.schema.json",\n\t"version": 1\n}\n',
		);
		const again = init(repo.dir, ["--profile", "team"]).env.data.changes;
		expect(again.every((c) => c.action === "none")).toBe(true);
	});

	it("an existing config is kept as written when nothing is missing", () => {
		const repo = baseRepo();
		const text =
			'{"$schema":"./config.schema.json","version":1,"seam_fit":{"max_areas":3}}';
		repo.put(".odin/config.json", text);
		const { env } = init(repo.dir, ["--write"]);
		expect(byPath(env.data.changes)[".odin/config.json"].action).toBe("none");
		expect(env.data.config).toEqual(JSON.parse(text));
		expect(repo.read(".odin/config.json")).toBe(text);
	});

	it("AR A: an existing architecture.postgres_stats_env is kept, and the team schema file knows the key", () => {
		const repo = baseRepo();
		const text =
			'{"$schema":"./config.schema.json","version":1,"architecture":{"postgres_stats_env":"DATABASE_URL"}}';
		repo.put(".odin/config.json", text);
		const { exitCode, env } = init(repo.dir, ["--profile", "team", "--write"]);
		expect(exitCode).toBe(0);
		expect(env.data.config).toEqual(JSON.parse(text));
		expect(repo.read(".odin/config.json")).toBe(text);
		const written = JSON.parse(repo.read(".odin/config.schema.json"));
		expect(written.properties.architecture.oneOf[0].properties).toHaveProperty(
			"postgres_stats_env",
		);
	});

	it("W4g B: existing ratchets are kept, and the team schema file knows the key", () => {
		const repo = baseRepo();
		const text =
			'{"$schema":"./config.schema.json","version":1,"ratchets":[{"id":"todo","pattern":"TODO","paths":["src/**"]}]}';
		repo.put(".odin/config.json", text);
		const { exitCode, env } = init(repo.dir, ["--profile", "team", "--write"]);
		expect(exitCode).toBe(0);
		expect(env.data.config).toEqual(JSON.parse(text));
		expect(repo.read(".odin/config.json")).toBe(text);
		const written = JSON.parse(repo.read(".odin/config.schema.json"));
		const [pattern, rule] = written.properties.ratchets.oneOf[0].items.oneOf;
		expect(pattern.properties).toHaveProperty("pattern");
		expect(rule.properties).toHaveProperty("rule");
	});

	it("W4h A: an existing maturity is kept, and the team schema file knows its levels", () => {
		const repo = baseRepo();
		const text =
			'{"$schema":"./config.schema.json","version":1,"maturity":"production"}';
		repo.put(".odin/config.json", text);
		const { exitCode, env } = init(repo.dir, ["--profile", "team", "--write"]);
		expect(exitCode).toBe(0);
		expect(env.data.config).toEqual(JSON.parse(text));
		expect(repo.read(".odin/config.json")).toBe(text);
		const written = JSON.parse(repo.read(".odin/config.schema.json"));
		expect(written.properties.maturity.oneOf[0].enum).toEqual([
			"prototype",
			"standard",
			"production",
		]);
	});

	it("W4h A: an unknown maturity is broken, never written over", () => {
		const repo = baseRepo();
		repo.put(".odin/config.json", '{"version":1,"maturity":"prod"}');
		const { exitCode, env } = init(repo.dir, ["--write"]);
		expect(exitCode).toBe(2);
		expect(env.summary).toContain('"maturity" must be one of');
	});

	it("an existing config with no version: merged, every key kept, version added", () => {
		const repo = baseRepo();
		repo.put(
			".odin/config.json",
			'{ "$schema": "x.json", "guidance": { "mode": "shadow" } }\n',
		);
		const { env } = init(repo.dir, ["--profile", "team", "--write"]);
		const merged = {
			$schema: "x.json",
			version: 1,
			guidance: { mode: "shadow" },
		};
		expect(env.data.config).toEqual(merged);
		expect(Object.keys(env.data.config)).toEqual([
			"$schema",
			"version",
			"guidance",
		]);
		expect(byPath(env.data.changes)[".odin/config.json"].action).toBe("update");
		expect(JSON.parse(repo.read(".odin/config.json"))).toEqual(merged);
	});

	it("team, an existing config without $schema: left as written, so a shared file never changes on every teammate's run", () => {
		const repo = baseRepo();
		repo.put(".odin/config.json", '{ "version": 1 }\n');
		const { env } = init(repo.dir, ["--profile", "team"]);
		expect(env.data.config).toEqual({ version: 1 });
		expect(byPath(env.data.changes)[".odin/config.json"].action).toBe("none");
		// Nothing would point at the schema file, so none is planned or written.
		expect(byPath(env.data.changes)).not.toHaveProperty([
			".odin/config.schema.json",
		]);
		init(repo.dir, ["--profile", "team", "--write"]);
		expect(existsSync(join(repo.dir, ".odin/config.schema.json"))).toBe(false);
	});

	it.each([
		["not JSON", "{ version: 1", "not valid JSON"],
		["an unknown key", '{ "version": 1, "nope": true }', 'unknown key "nope"'],
		["a wrong version", '{ "version": 2 }', '"version" must be 1'],
		["not an object", "[1]", "must be a JSON object"],
	])(
		"an existing config that does not parse (%s): broken, naming the parser's error, nothing written",
		(_, text, error) => {
			const repo = baseRepo();
			repo.put(".odin/config.json", text);
			const exclude = repo.read(".git/info/exclude");
			for (const args of [[], ["--write"]]) {
				const { exitCode, env } = init(repo.dir, args);
				expect(exitCode).toBe(2);
				expect(env.summary).toContain(".odin/config.json: ");
				expect(env.summary).toContain(error);
			}
			expect(repo.read(".git/info/exclude")).toBe(exclude);
			expect(repo.read(".odin/config.json")).toBe(text);
		},
	);

	/** A link at `linkPath` to `target` of `type`; skips when the OS refuses (EPERM). */
	const linkOrSkip = (ctx, target, linkPath, type) => {
		try {
			symlinkSync(target, linkPath, type);
		} catch (error) {
			if (error?.code === "EPERM" || error?.code === "EACCES")
				ctx.skip(`cannot create a link here (${error.code})`);
			throw error;
		}
		return { linkPath, target: readlinkSync(linkPath) };
	};

	/** `.odin/config.json` as a link to a missing file. */
	const danglingFile = (ctx, repo) => {
		mkdirSync(join(repo.dir, ".odin"));
		const target = join(repo.dir, "gone.json");
		return linkOrSkip(ctx, target, join(repo.dir, ".odin/config.json"), "file");
	};

	/** The `.odin` folder as a link (a junction on Windows) to a missing folder. */
	const danglingFolder = (ctx, repo) => {
		const target = join(repo.dir, "gone");
		mkdirSync(target);
		const made = linkOrSkip(ctx, target, join(repo.dir, ".odin"), "junction");
		rmdirSync(target);
		return made;
	};

	it.for([
		["file", danglingFile, "is a link to a missing file"],
		["folder", danglingFolder, "folder .odin is a link to a missing folder"],
	])(
		"G3: a dangling %s link on the way to .odin/config.json is broken, naming it, never 'no config'; nothing written, the link untouched",
		([, dangle, problem], ctx) => {
			const repo = baseRepo();
			const { linkPath, target } = dangle(ctx, repo);
			const exclude = repo.read(".git/info/exclude");
			for (const args of [[], ["--write"]]) {
				const { exitCode, env } = init(repo.dir, args);
				expect(exitCode).toBe(2);
				expect(env.status).toBe("broken");
				expect(env.summary).toContain(`.odin/config.json: ${problem}`);
			}
			expect(repo.read(".git/info/exclude")).toBe(exclude);
			expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
			expect(readlinkSync(linkPath)).toBe(target);
			expect(existsSync(linkPath)).toBe(false);
		},
	);

	it("no runner ambiguity: no runners key and no runner diagnostic", () => {
		const repo = zooRepo();
		repo.put("package.json", '{ "name": "app" }\n');
		repo.put("tests/a.test.mjs", "");
		linkVitest(repo);
		repo.commit("base");
		const { env } = init(repo.dir);
		expect(env.data.config).toEqual(PROPOSED);
		expect(env.diagnostics.filter((d) => d.includes("runner"))).toEqual([]);
	});

	it("an ambiguous test: no runner is guessed, so none is written, and the file is listed to confirm", () => {
		const repo = ambiguousRepo();
		const { exitCode, env } = init(repo.dir, ["--write"]);
		expect(exitCode).toBe(0);
		expect(env.data.config).toEqual(PROPOSED);
		expect(JSON.parse(repo.read(".odin/config.json"))).toEqual(PROPOSED);
		const runners = env.diagnostics.filter((d) => d.startsWith("runners: "));
		expect(runners).toHaveLength(1);
		expect(runners[0]).toContain(
			"e2e/home.spec.ts: playwright.config.ts gives no testDir, and vitest can also run it",
		);
		expect(runners[0]).toContain("confirm");
	});

	it("an existing runners entry that settles the ambiguity: kept, and nothing to confirm", () => {
		const repo = ambiguousRepo();
		const config = {
			$schema: "./config.schema.json",
			version: 1,
			runners: [{ match: "e2e/**", runner: "playwright", root: "." }],
		};
		repo.put(".odin/config.json", JSON.stringify(config));
		const { env } = init(repo.dir);
		expect(env.data.config).toEqual(config);
		expect(env.diagnostics.filter((d) => d.startsWith("runners: "))).toEqual(
			[],
		);
	});
});

const REVIEW_NEXT = "Try /odin:deep-review on your current changes.";
const RESEARCH_NEXT =
	"Try /odin:research <a question about this code> to see how Odin reads your repo.";

describe("odin init: the Day-1 suggestion and the zero-lock-in note", () => {
	it("the note says Odin adds nothing and how to remove it", () => {
		expect(init(baseRepo().dir).env.data.note).toBe(
			"Odin adds no build step and no runtime dependency. To remove it, uninstall the plugin and delete .odin/.",
		);
	});

	it("a clean tree with no upstream: try research", () => {
		expect(init(baseRepo().dir).env.data.next).toBe(RESEARCH_NEXT);
	});

	it("a changed tracked file: try deep-review", () => {
		const repo = baseRepo();
		repo.put("README.md", "changed\n");
		expect(init(repo.dir).env.data.next).toBe(REVIEW_NEXT);
	});

	it("an untracked file: try deep-review", () => {
		const repo = baseRepo();
		repo.put("new.ts", "export {};\n");
		expect(init(repo.dir).env.data.next).toBe(REVIEW_NEXT);
	});

	it("a branch ahead of its upstream: try deep-review; level with it: research", () => {
		const repo = baseRepo();
		const remote = zooFolder("odin-init-remote-");
		repo.git("init", "-q", "--bare", remote);
		repo.git("remote", "add", "origin", remote);
		repo.git("push", "-q", "-u", "origin", "main");
		expect(init(repo.dir).env.data.next).toBe(RESEARCH_NEXT);
		repo.put("b.txt", "b\n");
		repo.commit("ahead");
		expect(init(repo.dir).env.data.next).toBe(REVIEW_NEXT);
	});

	it("init's own writes never change the suggestion: it reads the tree before writing", () => {
		const repo = baseRepo();
		const { env } = init(repo.dir, ["--profile", "team", "--write"]);
		expect(env.data.next).toBe(RESEARCH_NEXT);
	});
});

describe("odin init: a broken call is exit 2", () => {
	it("outside a git repository", () => {
		const { exitCode, env } = init(zooFolder());
		expect(exitCode).toBe(2);
		expect(env.status).toBe("broken");
		expect(env.verdict).toBe("broken");
		expect(env.data).toBeNull();
	});

	it.each([
		[["--profile", "duo"]],
		[["--profile"]],
		[["--force"]],
		[["extra"]],
	])("a bad call: %j", (args) => {
		const repo = baseRepo();
		const { exitCode, env } = init(repo.dir, args);
		expect(exitCode).toBe(2);
		expect(env.status).toBe("broken");
		expect(env.diagnostics.join("\n")).toContain("usage: odin init");
		expect(existsSync(join(repo.dir, ".odin"))).toBe(false);
	});
});

describe("odin init in the copied-plugin smoke", () => {
	it("is a command the smoke requires", () => {
		expect(REQUIRED_COMMANDS).toContain("init");
	});

	it("its --schema is the envelope schema of a judging command", () => {
		const schema = initSchema();
		expect(schema).toEqual(
			envelopeSchema({
				name: "init",
				judges: true,
				dataSchema: schema.oneOf[0].properties.data,
			}),
		);
	});
});
