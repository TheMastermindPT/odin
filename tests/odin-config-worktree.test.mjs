// tests/odin-config-worktree.test.mjs: which `.odin/config.json` counts in a linked
// worktree. In solo mode the file is gitignored, so it is in the main checkout only: a
// worktree's own config wins, without one the main checkout's counts, and a command that
// reports its config says so. A config there that cannot be used is broken, never skipped.
// Every reader is asked through its own command or hook, in throwaway repositories.

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decide as guard } from "../hooks/guard-secret-reads.mjs";
import { guidanceText } from "../hooks/inject-guidance.mjs";
import { findInterpreter } from "../skills/_shared/facts/python-find.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { ODIN } from "./helpers/odin.ts";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	initRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { bareRepo } from "./helpers/worktree-fixtures.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-config-worktree-");
afterEach(clean);

const CONFIG = ".odin/config.json";
const configText = (config) => JSON.stringify({ version: 1, ...config });

/** A main checkout whose `.odin/` is gitignored, holding `config` (a text as it is, null:
    none), and a linked worktree of it on `feat/x`, made after `files` are committed. */
const solo = (config, files = {}) => {
	const dir = temp();
	const main = ignoredOdinRepo(dir);
	for (const [path, text] of Object.entries(files)) put(main, path, text);
	if (Object.keys(files).length > 0) {
		git(main, "add", "-A");
		git(main, "commit", "-q", "-m", "files");
	}
	const text = typeof config === "string" ? config : configText(config);
	if (config !== null) put(main, CONFIG, text);
	const wt = `${dir}/wt`;
	git(main, "worktree", "add", "-q", "-b", "feat/x", wt);
	return { dir, main, wt };
};

const odin = (cwd, ...args) => {
	const { text, exitCode } = runCli(args, { cwd });
	return { exitCode, ...JSON.parse(text) };
};

const saidFrom = (main) => `${CONFIG} read from the main checkout ${main}`;

describe("the config of a linked worktree", () => {
	it(
		"is the main checkout's when the worktree has none",
		() => {
			const { wt } = solo({ maturity: "production" });
			expect(loadOdinConfig(wt).maturity).toBe("production");
		},
		TIMEOUT,
	);

	it(
		"is the worktree's own when it has one, whole: nothing is merged in",
		() => {
			const { wt } = solo({
				maturity: "production",
				suite: { command: ["npm", "test"] },
			});
			put(wt, CONFIG, configText({ maturity: "prototype" }));
			const config = loadOdinConfig(wt);
			expect(config.maturity).toBe("prototype");
			expect(config.suite.command).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"a worktree's own broken config is broken, whatever the main checkout has",
		() => {
			const { wt } = solo({ maturity: "production" });
			put(wt, CONFIG, "{");
			expect(() => loadOdinConfig(wt)).toThrow(OdinConfigError);
		},
		TIMEOUT,
	);

	it(
		"a broken config of the main checkout is broken, and named by its folder",
		() => {
			const { main, wt } = solo('{"version":2}');
			const read = () => loadOdinConfig(wt);
			expect(read).toThrow(OdinConfigError);
			expect(read).toThrow(
				`${CONFIG}: in the main checkout ${main}: "version" must be 1, got 2`,
			);
		},
		TIMEOUT,
	);

	it(
		"a config link to a missing file in the main checkout is broken, never no config",
		(ctx) => {
			const { main, wt } = solo(null);
			mkdirSync(join(main, ".odin"), { recursive: true });
			const skip = danglingLink(`${main}/${CONFIG}`);
			if (skip) return ctx.skip(skip);
			expect(() => loadOdinConfig(wt)).toThrow("is a link to a missing file");
		},
		TIMEOUT,
	);

	it(
		"a main checkout that cannot be told is broken, never no config",
		() => {
			const { wt } = solo({ maturity: "production" });
			// git hides the file on Windows, where a hidden file cannot be written over.
			rmSync(join(wt, ".git"));
			writeFileSync(join(wt, ".git"), "nothing git writes\n");
			expect(() => loadOdinConfig(wt)).toThrow(OdinConfigError);
		},
		TIMEOUT,
	);

	it(
		"the main checkout itself, a worktree of a bare repository and a submodule read only their own",
		() => {
			const { main } = solo(null);
			expect(loadOdinConfig(main).maturity).toBe("standard");
			expect(loadOdinConfig(bareRepo(temp()).wt1).maturity).toBe("standard");

			const dir = temp();
			const source = initRepo(`${dir}/source`);
			const parent = initRepo(`${dir}/parent`);
			put(parent, CONFIG, configText({ maturity: "production" }));
			git(
				parent,
				"-c",
				"protocol.file.allow=always",
				"submodule",
				"add",
				"-q",
				source,
				"sub",
			);
			expect(loadOdinConfig(`${parent}/sub`).maturity).toBe("standard");
		},
		TIMEOUT,
	);

	it(
		"a runner's root may be in either checkout; in neither it is broken",
		() => {
			const runners = [{ match: "web/**", runner: "vitest", root: "web" }];
			const { main, wt } = solo({ runners });
			expect(() => loadOdinConfig(wt)).toThrow("runners[0].root web");
			mkdirSync(join(main, "web"));
			expect(loadOdinConfig(wt).runners).toEqual(runners);
		},
		TIMEOUT,
	);
});

describe("facts.python of the main checkout's config", () => {
	const PYTHON = ".venv/bin/python";
	/** A venv git ignores in `root`: a binary's first bytes and a `pyvenv.cfg`. */
	const venv = (root) => {
		put(root, ".venv/pyvenv.cfg", `home = ${root}\n`);
		return put(root, PYTHON, "MZ\0\0");
	};
	const found = (wt) =>
		findInterpreter({
			root: wt,
			configured: loadOdinConfig(wt).facts.python,
			env: {},
		});

	it(
		"runs the main checkout's venv, unless the worktree has its own",
		() => {
			const { main, wt } = solo({ facts: { python: PYTHON } });
			const shared = venv(main);
			expect(found(wt).python).toBe(shared);
			expect(found(wt).how).toBe("config");
			const own = venv(wt);
			expect(found(wt).python).toBe(own);
		},
		TIMEOUT,
	);

	it(
		"never runs a venv committed to the repository, as in the main checkout",
		() => {
			const { main, wt } = solo({ facts: { python: PYTHON } });
			venv(main);
			git(main, "add", "-f", ".venv");
			expect(found(main).python).toBeUndefined();
			const refused = found(wt);
			expect(refused.python).toBeUndefined();
			expect(refused.why).toContain("not an untracked venv");
		},
		TIMEOUT,
	);
});

describe("each command reads that config", () => {
	it(
		"odin doctor reports it and says where it is from",
		() => {
			const { main, wt } = solo({ maturity: "production" });
			const at = (cwd) =>
				odin(cwd, "doctor").data.checks.find((c) => c.id === "config").summary;
			expect(at(wt)).toContain("maturity: production (config)");
			expect(at(wt)).toContain(saidFrom(main));
			expect(at(main)).not.toContain("read from the main checkout");
		},
		TIMEOUT,
	);

	it(
		"odin queue records the suite and odin suite-proof proves it",
		() => {
			const { dir, main, wt } = solo({
				suite: { command: ["node", "suite.cjs"] },
			});
			put(wt, "suite.cjs", "process.exit(0);\n");
			git(wt, "add", "-A");
			git(wt, "commit", "-q", "-m", "suite");
			const owed = odin(wt, "suite-proof");
			expect(owed.data.state).toBe("owed");
			expect(owed.diagnostics).toContain(saidFrom(main));
			const env = { ...process.env, ODIN_QUEUE_DIR: join(dir, "queue") };
			delete env.ODIN_QUEUE_HELD;
			const run = spawnSync(
				process.execPath,
				[ODIN, "queue", "--", "node", "suite.cjs"],
				{ cwd: wt, env, encoding: "utf-8", timeout: TIMEOUT },
			);
			expect(run.status, run.stderr).toBe(0);
			expect(odin(wt, "suite-proof").data.state).toBe("proven");
		},
		TIMEOUT,
	);

	it(
		"odin queue --mutation runs mutation.command and says where it is from",
		() => {
			const { dir, main, wt } = solo({
				mutation: { command: ["node", "print.cjs", "{files}"] },
			});
			put(wt, "print.cjs", "console.log(process.argv[2]);\n");
			put(wt, "src/a.ts", "export const a = 1;\n");
			git(wt, "add", "-A");
			git(wt, "commit", "-q", "-m", "work");
			const env = { ...process.env, ODIN_QUEUE_DIR: join(dir, "queue") };
			for (const name of ["ODIN_QUEUE_HELD", "ODIN_QUEUE_SLOTS", "ODIN_RUN"])
				delete env[name];
			const run = spawnSync(
				process.execPath,
				[ODIN, "queue", "--mutation", "main"],
				{ cwd: wt, env, encoding: "utf-8", timeout: TIMEOUT },
			);
			expect(run.status, run.stdout + run.stderr).toBe(0);
			expect(run.stderr).toContain(saidFrom(main));
		},
		TIMEOUT,
	);

	it(
		"odin scan accepts what secrets.allow accepts and says where it is from",
		() => {
			const token = ["gh", "p_", "a".repeat(36)].join("");
			const allow = [
				{ path: "key.txt", rule_id: "github-token", reason: "fixture" },
			];
			const { main, wt } = solo(
				{ secrets: { allow } },
				{ "key.txt": `${token}\n` },
			);
			const scan = odin(wt, "scan", "--all");
			expect(scan.exitCode, scan.summary).toBe(0);
			expect(scan.summary).toContain("1 suppressed");
			expect(scan.diagnostics).toContain(saidFrom(main));
		},
		TIMEOUT,
	);

	it(
		"odin ratchet counts the configured ratchets and says where they are from",
		() => {
			const ratchets = [{ id: "todo", pattern: "TODO", paths: ["**"] }];
			const { main, wt } = solo({ ratchets }, { "a.txt": "TODO\n" });
			const ratchet = odin(wt, "ratchet");
			expect(ratchet.data.ratchets.map((r) => r.id)).toEqual(["todo"]);
			expect(ratchet.diagnostics).toContain(saidFrom(main));
		},
		TIMEOUT,
	);

	const REVS = ["--base", "HEAD~1"];
	const TEST = ["--test", "a.test.mjs::a", "--", "node", "{report}"];
	const RED = ["--commit", "HEAD", ...TEST];
	it.each([
		[
			"preflight",
			["--slice-file", "s.md", "--slice", "s", ...REVS, "--candidate", "HEAD"],
		],
		["reprove-red", [...REVS, ...RED]],
		["seam-fit", ["--paths", "a.test.mjs"]],
		["lessons", ["check"]],
	])(
		"odin %s is broken on a broken config of the main checkout",
		(command, args) => {
			const { main, wt } = solo('{"version":2}', { "s.md": "# s\n" });
			put(wt, "a.test.mjs", "");
			git(wt, "add", "-A");
			git(wt, "commit", "-q", "-m", "work");
			const res = odin(wt, command, ...args);
			expect(res.exitCode).toBe(2);
			expect(JSON.stringify(res)).toContain(`in the main checkout ${main}`);
		},
		TIMEOUT,
	);

	it(
		"odin init proposes the config that counts there, and warns that its own copy replaces it",
		() => {
			const { main, wt } = solo({ maturity: "production" });
			const init = odin(wt, "init", "--suite", "npm test");
			expect(init.data.config).toMatchObject({
				maturity: "production",
				suite: { command: ["npm", "test"] },
			});
			expect(init.data.first_time).toBe(false);
			expect(init.diagnostics.join("\n")).toContain(
				`${main}/${CONFIG} counts in this worktree`,
			);
		},
		TIMEOUT,
	);
});

describe("the hooks read that config", () => {
	const readEnv = (cwd) =>
		guard({ tool_name: "Read", tool_input: { file_path: ".env" }, cwd });
	const read_allow = [{ path: ".env", reason: "fixture" }];

	it(
		"the secret-read guard: a gitignored config of the main checkout accepts an untracked .env",
		() => {
			const { wt } = solo({ secrets: { read_allow } });
			put(wt, ".env", "A=1\n");
			expect(readEnv(wt)).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"the secret-read guard: a committed config of the main checkout never opens an untracked .env",
		() => {
			const { main, wt } = solo({ secrets: { read_allow } });
			git(main, "add", "-f", CONFIG);
			git(main, "commit", "-q", "-m", "config");
			put(wt, ".env", "A=1\n");
			expect(readEnv(wt)?.reason).toContain("that git does not track");
		},
		TIMEOUT,
	);

	it(
		"the guidance injector follows guidance.mode of the main checkout",
		() => {
			const { wt } = solo({ guidance: { mode: "shadow" } });
			put(wt, ".odin/guidance/architecture.md", "Root rule.\n");
			const file = put(wt, "a.txt", "a\n");
			const told = guidanceText({
				tool_name: "Read",
				tool_input: { file_path: file },
				cwd: wt,
				session_id: "s1",
			});
			expect(told).toContain("Root rule.");
			expect(commonDirOf(wt)).toContain("/main/.git");
		},
		TIMEOUT,
	);
});
