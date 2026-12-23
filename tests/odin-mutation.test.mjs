// tests/odin-mutation.test.mjs: `mutation.command`, the project's own mutation command. The
// config reads it (and only the two file placeholders), `odin queue --mutation <base>` runs
// it in the queue on the files the candidate changes, and `odin init` and `odin doctor`
// propose it without ever writing it.
//
// The command run is a script that prints its words; the queue folder is the test's own.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withFiles } from "../skills/_shared/mutation-words.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const NODE = process.execPath;
const TIMEOUT = scaled(60_000);

beforeEach(() => {
	const empty = join(zooFolder("odin-mutation-gitconfig-"), "global.gitconfig");
	writeFileSync(empty, "");
	vi.stubEnv("GIT_CONFIG_GLOBAL", empty);
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
	vi.unstubAllEnvs();
	cleanupZoo();
});

const configText = (command) =>
	JSON.stringify({ version: 1, mutation: { command } });

describe("the config's mutation.command", () => {
	it("is null when left out, and keeps the words given", () => {
		expect(loadOdinConfig(zooFolder()).mutation).toEqual({ command: null });
		for (const left of [{}, { mutation: null }, { mutation: {} }])
			expect(
				parseOdinConfig(JSON.stringify({ version: 1, ...left })).mutation,
			).toEqual({ command: null });
		for (const words of [
			["make", "mutants"],
			["tool", "{files}"],
			["tool", "--only={files:,}"],
		])
			expect(parseOdinConfig(configText(words)).mutation.command).toEqual(
				words,
			);
	});

	it.each([
		["tool {files}", "mutation.command must be a list of words"],
		[[], "mutation.command must be a list of words"],
		[["tool", ""], "mutation.command must be a list of words"],
		[["tool", "{files:;}"], "knows only the placeholders {files} and"],
		[["tool", "{files"], "knows only the placeholders {files} and"],
		[["{files}"], "must start with a program"],
	])("%j is an error with an example", (command, problem) => {
		const read = () => parseOdinConfig(configText(command));
		expect(read).toThrow(OdinConfigError);
		expect(read).toThrow(problem);
		expect(read).toThrow("example: ");
	});
});

/** A repository on `main` with one source file, and a branch that changes `files` (null:
    deleted). `command` is the mutation command, after the script that prints its words. */
const candidate = (command, files) => {
	const repo = zooRepo();
	repo.put("src/old.ts", "export const old = 1;\n");
	repo.put("src/gone.ts", "export const gone = 1;\n");
	repo.put(
		"print.cjs",
		"process.stdout.write(JSON.stringify([process.cwd(), process.argv.slice(2)])); process.exit(3);\n",
	);
	if (command !== null)
		repo.put(".odin/config.json", configText([NODE, "print.cjs", ...command]));
	repo.commit("base");
	const base = repo.git("rev-parse", "HEAD").trim();
	repo.git("checkout", "-q", "-b", "slice");
	for (const [path, text] of Object.entries(files)) {
		if (text === null) repo.git("rm", "-q", path);
		else repo.put(path, text);
	}
	repo.commit("candidate");
	return { repo, base };
};

const queue = (cwd, args) => {
	const env = { ...process.env, ODIN_QUEUE_DIR: join(zooFolder(), "queue") };
	for (const name of ["ODIN_QUEUE_HELD", "ODIN_QUEUE_SLOTS", "ODIN_RUN"])
		delete env[name];
	return spawnSync(NODE, [ODIN, "queue", ...args], {
		cwd,
		encoding: "utf-8",
		env,
		timeout: TIMEOUT,
	});
};

const wordsOf = (res) => JSON.parse(res.stdout)[1];

const CHANGES = {
	"src/a.ts": "export const a = 1;\n",
	"src/deep/b.py": "b = 1\n",
	"src/gone.ts": null,
	"tests/a.test.ts": "import '../src/a';\n",
	"vite.config.ts": "export default {};\n",
	"dist/a.js": "var a;\n",
	"README.md": "docs\n",
};

describe("odin queue --mutation", () => {
	it(
		"runs the command on the source files the candidate changes, from the top folder",
		() => {
			const { repo, base } = candidate(
				["--mutate", "{files:,}", "--file={files}", "{files}"],
				CHANGES,
			);
			const res = queue(join(repo.dir, "src"), ["--mutation", base]);
			const [cwd, words] = JSON.parse(res.stdout);
			expect(existsSync(join(cwd, "print.cjs"))).toBe(true);
			expect(words).toEqual([
				"--mutate",
				"src/a.ts,src/deep/b.py",
				"--file=src/a.ts",
				"--file=src/deep/b.py",
				"src/a.ts",
				"src/deep/b.py",
			]);
			expect(res.status, "the command's own exit code").toBe(3);
			expect(res.stderr).toContain(
				"mutating 2 of the 7 files changed (1 deleted) in ",
			);
			expect(res.stderr).toMatch(
				/left out .*: dist\/a\.js, tests\/a\.test\.ts, vite\.config\.ts/,
			);
		},
		TIMEOUT,
	);

	it(
		"reads the range from the merge-base: what the target gained is not mutated",
		() => {
			const { repo } = candidate(["{files}"], { "src/a.ts": "1;\n" });
			repo.git("checkout", "-q", "main");
			repo.put("src/other.ts", "2;\n");
			repo.commit("target moves");
			repo.git("checkout", "-q", "slice");
			expect(wordsOf(queue(repo.dir, ["--mutation", "main"]))).toEqual([
				"src/a.ts",
			]);
		},
		TIMEOUT,
	);

	it(
		"a command with no place for the files runs as written, and says it is not scoped",
		() => {
			const { repo, base } = candidate(["all"], CHANGES);
			const res = queue(repo.dir, ["--mutation", base]);
			expect(wordsOf(res)).toEqual(["all"]);
			expect(res.stderr).toContain("not scoped");
			expect(res.stderr).not.toContain("mutating");
		},
		TIMEOUT,
	);

	it.each([
		["only docs", { "README.md": "docs\n" }, "1 file changed"],
		["only a deletion", { "src/gone.ts": null }, "1 file changed (1 deleted)"],
	])(
		"nothing to mutate (%s): nothing runs, and the envelope says uncertain, no pass",
		(_, files, count) => {
			const { repo, base } = candidate(["{files}"], files);
			const res = queue(repo.dir, ["--mutation", base]);
			expect(res.status).toBe(0);
			expect(res.stderr).toContain("nothing to mutate");
			const envelope = JSON.parse(res.stdout);
			expect(envelope).toMatchObject({
				status: "ok",
				verdict: "uncertain",
				data: { state: "nothing-to-mutate" },
			});
			expect(envelope.summary).toContain(count);
			expect(envelope.summary).toContain("the command did not run");
			const schema = JSON.parse(
				runCli(["queue", "--schema"], { cwd: repo.dir }).text,
			);
			expect(validate(envelope, schema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an untracked file is no uncommitted change, and is not mutated",
		() => {
			const { repo, base } = candidate(["{files}"], { "src/a.ts": "1;\n" });
			repo.put("src/untracked.ts", "2;\n");
			expect(wordsOf(queue(repo.dir, ["--mutation", base]))).toEqual([
				"src/a.ts",
			]);
		},
		TIMEOUT,
	);

	it("a file named like a placeholder is filled in once", () => {
		const files = ["src/{files}.ts", "src/{files:,}.ts"];
		expect(withFiles(["t", "{files:,}"], ["src/{files}.ts", "b"])).toEqual([
			"t",
			"src/{files}.ts,b",
		]);
		expect(withFiles(["t", "--f={files}"], files)).toEqual([
			"t",
			"--f=src/{files}.ts",
			"--f=src/{files:,}.ts",
		]);
	});

	it(
		"warns of a file name that a tool may read as a pattern",
		() => {
			const { repo, base } = candidate(["{files}"], {
				"app/[id]/page.tsx": "1;\n",
			});
			const res = queue(repo.dir, ["--mutation", base]);
			expect(wordsOf(res)).toEqual(["app/[id]/page.tsx"]);
			expect(res.stderr).toMatch(/patterns may skip these.*app\/\[id\]/);
		},
		TIMEOUT,
	);

	it.each([
		[
			"no command configured",
			{ command: null },
			"set mutation.command in .odin/config.json",
		],
		[
			"a base that names no commit",
			{ args: () => ["no-such-rev"] },
			"--mutation no-such-rev does not name a commit",
		],
		[
			"a base with nothing after it",
			{ args: () => ["HEAD"] },
			"HEAD has no commits beyond its merge-base with --mutation: nothing to mutate",
		],
		[
			"a file name that reads as an option",
			{ file: "-a.ts" },
			"reads as an option: -a.ts",
		],
		[
			"a command given too",
			{ args: ({ base }) => [base, "--", "other"] },
			"no command after --",
		],
		[
			"an uncommitted change",
			{
				args: ({ repo, base }) => {
					repo.put("src/old.ts", "changed\n");
					return [base];
				},
			},
			"uncommitted changes",
		],
		[
			"a comma in a name that commas join",
			{ command: ["{files:,}"], file: "src/a,b.ts" },
			"a file name with a comma",
		],
		[
			"a command that needs a shell",
			{ command: ["{files}", "&&", "other"] },
			"mutation.command[3] needs a shell",
		],
	])(
		"%s is broken, exit 125, and nothing runs",
		(_, given, why) => {
			const {
				command = ["{files}"],
				file = "src/a.ts",
				args = ({ base }) => [base],
			} = given;
			const made = candidate(command, { [file]: "1;\n" });
			const res = queue(made.repo.dir, ["--mutation", ...args(made)]);
			expect(res.status).toBe(125);
			expect(res.stderr).toContain(why);
			expect(JSON.parse(res.stdout)).toMatchObject({ status: "broken" });
		},
		TIMEOUT,
	);
});

const project = (files) => {
	const repo = zooRepo();
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	repo.commit("base");
	return repo;
};
const cli = (cwd, args) => JSON.parse(runCli(args, { cwd }).text);
const proposalOf = (repo) => cli(repo.dir, ["init"]).data.mutation;
const doctorConfig = (repo) =>
	cli(repo.dir, ["doctor"]).data.checks.find(({ id }) => id === "config");

const STRYKER = JSON.stringify({
	devDependencies: { "@stryker-mutator/core": "^9.0.0" },
});
const PROPOSED = ["pnpm", "exec", "stryker", "run", "--mutate", "{files:,}"];

describe("init and doctor propose mutation.command, and never write it", () => {
	it("Stryker: a command scoped to the files, through the package manager", () => {
		const repo = project({ "package.json": STRYKER, "pnpm-lock.yaml": "" });
		expect(proposalOf(repo)).toEqual({
			detected: PROPOSED,
			from: "package.json @stryker-mutator/core",
			configured: null,
			note: null,
		});
		const check = doctorConfig(repo);
		expect(check.status).toBe("ok");
		expect(check.summary).toContain(JSON.stringify(PROPOSED));
		// The proposal is a command the config accepts.
		expect(parseOdinConfig(configText(PROPOSED)).mutation.command).toEqual(
			PROPOSED,
		);
	});

	it("init --write leaves the key out", () => {
		const repo = project({ "package.json": STRYKER });
		const env = cli(repo.dir, ["init", "--write"]);
		const schema = JSON.parse(
			runCli(["init", "--schema"], { cwd: repo.dir }).text,
		);
		expect(validate(env, schema)).toEqual([]);
		expect(env.data.config).not.toHaveProperty("mutation");
		expect(JSON.parse(repo.read(".odin/config.json"))).not.toHaveProperty(
			"mutation",
		);
	});

	it("mutmut takes no file list: no command, and a note that says why", () => {
		const repo = project({ "pyproject.toml": "[tool.mutmut]\n" });
		const { detected, note } = proposalOf(repo);
		expect(detected).toBeNull();
		expect(note).toContain("by name, not by file");
		expect(doctorConfig(repo).summary).toContain("by name, not by file");
	});

	it.each(["suite", "mutation"])(
		"a %s command that needs a shell: a doctor problem, and init is uncertain",
		(key) => {
			const command = ["build", "&&", "check"];
			const repo = project({
				".odin/config.json": JSON.stringify({ version: 1, [key]: { command } }),
			});
			const named = `.odin/config.json: ${key}.command[1] needs a shell`;
			const check = doctorConfig(repo);
			expect(check.status).toBe("problem");
			expect(check.summary).toContain(named);
			const env = cli(repo.dir, ["init"]);
			expect(env.verdict).toBe("uncertain");
			expect(env.diagnostics.join("\n")).toContain(named);
		},
	);

	it("no tool, or a command configured already: doctor says nothing", () => {
		expect(doctorConfig(project({ "README.md": "x\n" })).summary).not.toContain(
			"mutation",
		);
		const repo = project({ "package.json": STRYKER });
		mkdirSync(join(repo.dir, ".odin"), { recursive: true });
		repo.put(".odin/config.json", configText(["make", "mutants"]));
		expect(doctorConfig(repo).summary).not.toContain("mutation");
		expect(proposalOf(repo).configured).toEqual(["make", "mutants"]);
	});
});
