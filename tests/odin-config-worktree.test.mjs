// tests/odin-config-worktree.test.mjs: which `.odin/config.json` counts in a linked
// worktree. In solo mode the file is gitignored, so it is in the main checkout only: a
// worktree's own config wins, without one the main checkout's counts, and a command that
// reports its config says so. A config there that cannot be used is broken, never skipped.
// Every reader is asked through its own command or hook, in throwaway repositories.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decide as guard } from "../hooks/guard-secret-reads.mjs";
import { guidanceText } from "../hooks/inject-guidance.mjs";
import { findInterpreter } from "../skills/_shared/facts/python-find.mjs";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { ODIN, runOdin } from "./helpers/odin.ts";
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
		"finds a relative facts.astGrep from the main checkout when the worktree has none there",
		() => {
			const astGrep = "tools/ast-grep.exe";
			const { main, wt } = solo({ facts: { astGrep } });
			const read = () => loadOdinConfig(wt).facts.astGrep;
			expect(read()).toBe(astGrep);
			put(main, astGrep, "");
			expect(read()).toBe(resolve(main, astGrep));
			put(wt, astGrep, "");
			expect(read()).toBe(astGrep);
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
			const { data, diagnostics } = odin(wt, "doctor");
			const config = data.checks.find((c) => c.id === "config").summary;
			expect(config).toContain("maturity: production (config)");
			expect(diagnostics).toContain(saidFrom(main));
			expect(odin(main, "doctor").diagnostics.join("\n")).not.toContain(
				"read from the main checkout",
			);
		},
		TIMEOUT,
	);

	it(
		"odin preflight and odin reprove-red say it once, and only for the call that read it",
		() => {
			const { main, wt } = solo({ maturity: "production" });
			put(wt, "a.test.mjs", 'it("B1: adds", () => {});\n');
			git(wt, "add", "-A");
			git(wt, "commit", "-q", "-m", "work");
			const contract =
				"### Test Contract: s\n\n- **Behavior B1**: It adds.\n  - Example: 1 -> 1.\n";
			put(wt, "s.md", contract);
			const said = ({ diagnostics }) =>
				diagnostics.filter((line) => line === saidFrom(main));
			const revs = ["--base", "HEAD~1", "--candidate", "HEAD"];
			const preflight = odin(wt, "preflight", "--slice-file", "s.md", ...revs);
			expect(preflight.status, preflight.summary).toBe("ok");
			expect(said(preflight)).toHaveLength(1);

			const range = ["--base", "HEAD~1", "--commit", "HEAD"];
			const fails = [process.execPath, "-e", "process.exit(1)"];
			const red = odin(wt, "reprove-red", ...range, "--", ...fails);
			expect(said(red), JSON.stringify(red)).toHaveLength(1);

			put(wt, CONFIG, configText({}));
			expect(said(odin(wt, "seam-fit", "--paths", "a.test.mjs"))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a broken call says too which config it read",
		() => {
			const { main, wt } = solo({ maturity: "production" });
			put(wt, "src/a.ts", "export const a = 1;\n");
			git(wt, "add", "-A");
			git(wt, "commit", "-q", "-m", "work");
			const res = odin(wt, "queue", "--mutation", "main");
			expect(res.exitCode).not.toBe(0);
			expect(res.summary).toContain("no mutation command is configured");
			expect(res.diagnostics).toContain(saidFrom(main));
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

describe("odin ratchet with the main checkout's ratchets", () => {
	const ratchets = [{ id: "todo", pattern: "TODO", paths: ["**"] }];
	const BASELINE = ".odin/ratchets.json";
	/** One TODO at the baseline of the main checkout, three more in the worktree. */
	const risen = () => {
		const at = solo({ ratchets }, { "a.txt": "TODO\n" });
		put(at.main, BASELINE, '{"todo":1}\n');
		put(at.wt, "b.txt", "TODO\nTODO\nTODO\n");
		git(at.wt, "add", "-A");
		git(at.wt, "commit", "-q", "-m", "worse");
		return at;
	};

	it(
		"compares with the main checkout's baseline when the worktree has none",
		() => {
			const { wt } = risen();
			const res = odin(wt, "ratchet");
			expect(res.exitCode).toBe(1);
			expect(res.summary).toContain("todo 1 -> 4");
		},
		TIMEOUT,
	);

	it.each([[[]], [["--allow-increase", "todo", "--reason", "x"]]])(
		"refuses --update %j there, names the folder to run it in and writes nothing",
		(extra) => {
			const { main, wt } = risen();
			const res = odin(wt, "ratchet", "--update", ...extra);
			expect(res.exitCode).toBe(1);
			expect(res.verdict).toBe("changes-required");
			expect(res.summary).toContain(`run odin ratchet --update in ${main}`);
			expect(existsSync(join(wt, BASELINE))).toBe(false);
			expect(readFileSync(join(main, BASELINE), "utf-8")).toBe('{"todo":1}\n');
		},
		TIMEOUT,
	);

	it(
		"refuses --update too when neither checkout has a baseline",
		() => {
			const { main, wt } = solo({ ratchets }, { "a.txt": "TODO\n" });
			const res = odin(wt, "ratchet", "--update");
			expect(res.exitCode).toBe(1);
			expect(res.summary).toContain(main);
			expect(existsSync(join(wt, BASELINE))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"keeps to the worktree's own baseline, and updates it, when it has one",
		() => {
			const { wt } = risen();
			put(wt, BASELINE, '{"todo":9}\n');
			expect(odin(wt, "ratchet").exitCode).toBe(0);
			expect(odin(wt, "ratchet", "--update").data.updated).toBe(true);
			expect(readFileSync(join(wt, BASELINE), "utf-8")).toContain('"todo": 4');
		},
		TIMEOUT,
	);
});

describe("review.cross never comes from another checkout", () => {
	const review = { cross: { driver: "agy" } };
	const AGY = ["agy", "agy.exe", "agy.cmd", "agy.bat"];
	/** `odin cross run` with no agy on PATH, so that none can ever start. */
	const cross = (cwd, ...args) => {
		const parts = (process.env.PATH ?? "").split(delimiter);
		const PATH = parts
			.filter((dir) => !AGY.some((name) => existsSync(join(dir, name))))
			.join(delimiter);
		const env = Object.fromEntries(
			Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
		);
		const run = ["cross", "run", "--role", "review", "--packet", "p.md"];
		return runOdin([...run, "--rev", "HEAD", ...args], cwd, {
			...env,
			PATH,
			LOCALAPPDATA: cwd,
			HOME: cwd,
			USERPROFILE: cwd,
		}).json();
	};

	it(
		"is off in a worktree without its own config, and says where it is on",
		() => {
			const { main, wt } = solo({ review, maturity: "production" });
			put(wt, "p.md", "# packet\n");
			expect(loadOdinConfig(wt).review.cross).toBe(null);
			expect(loadOdinConfig(wt).maturity).toBe("production");
			expect(loadOdinConfig(main).review.cross).toMatchObject(review.cross);

			const only = `review.cross in ${main}/${CONFIG} turns it on only there`;
			const off = cross(wt);
			expect(off.verdict).toBe("uncertain");
			expect(off.summary).toContain("cross-model review is off");
			expect(off.summary).toContain(only);
			const asked = cross(wt, "--driver", "agy");
			expect(asked.verdict).toBe("changes-required");
			expect(asked.summary).toContain("ask the developer before sending");
			expect(asked.summary).toContain(only);
		},
		TIMEOUT,
	);

	it(
		"does not name the main checkout when its config leaves it off",
		() => {
			const { wt } = solo({ maturity: "production" });
			put(wt, "p.md", "# packet\n");
			expect(cross(wt).summary).toBe("unavailable: cross-model review is off");
		},
		TIMEOUT,
	);

	it(
		"odin init says that the copy it proposes would turn it on in the worktree",
		() => {
			const { wt } = solo({ review });
			expect(odin(wt, "init").diagnostics.join("\n")).toContain(
				"the copy turns review.cross on here too",
			);
		},
		TIMEOUT,
	);

	it.each([
		["with ratchets, that their baseline does not come along", true],
		["without ratchets, nothing of a baseline", false],
	])(
		"odin init says, %s",
		(_name, has) => {
			const ratchets = has
				? [{ id: "todo", pattern: "TODO", paths: ["**"] }]
				: [];
			const { wt } = solo({ ratchets });
			const said = odin(wt, "init").diagnostics.join("\n");
			expect(said).toContain("which replaces it whole");
			expect(said.includes("ratchet baseline stays behind")).toBe(has);
		},
		TIMEOUT,
	);
});

describe("a main checkout that is not there, or cannot be told", () => {
	const UNTOLD = "cannot tell the main checkout of this worktree";

	it.each([
		["core.bare as git writes it", (dir) => git(dir, "config", "core.bare")],
		[
			"core.bare in config.worktree",
			(dir) => {
				git(dir, "config", "extensions.worktreeConfig", "true");
				git(dir, "config", "--unset", "core.bare");
				git(dir, "config", "--worktree", "core.bare", "true");
			},
		],
	])(
		"a bare repository at proj/.git has none: %s",
		(_, setBare) => {
			const dir = temp();
			const source = initRepo(`${dir}/source`);
			const proj = `${dir}/proj`;
			mkdirSync(proj);
			git(proj, "clone", "-q", "--bare", source, ".git");
			setBare(`${proj}/.git`);
			const wt = `${proj}/feat`;
			git(proj, "worktree", "add", "-q", "-b", "feat/x", wt);
			put(proj, CONFIG, configText({ maturity: "production" }));
			put(proj, ".odin/x.md", "x\n");
			expect(loadOdinConfig(wt).maturity).toBe("standard");
			expect(foundPath(".odin/x.md", wt)).toBe(".odin/x.md");
			expect(odin(wt, "lessons", "check").diagnostics).toEqual([]);
		},
		TIMEOUT,
	);

	/** A worktree of a repository whose git dir is elsewhere (--separate-git-dir). */
	const separate = () => {
		const dir = temp();
		const main = initRepo(`${dir}/main`);
		git(main, "init", "-q", "--separate-git-dir", `${dir}/store`);
		git(main, "worktree", "add", "-q", "-b", "feat/x", `${dir}/wt`);
		return { main, wt: `${dir}/wt` };
	};

	it(
		"--separate-git-dir: one diagnostic, and the main checkout itself says nothing",
		() => {
			const { main, wt } = separate();
			put(main, CONFIG, configText({ maturity: "production" }));
			const said = (cwd) =>
				odin(cwd, "seam-fit", "--paths", "a.txt").diagnostics.filter((line) =>
					line.includes(UNTOLD),
				);
			expect(said(wt)).toHaveLength(1);
			expect(said(main)).toEqual([]);
			put(wt, CONFIG, configText({}));
			expect(said(wt)).toEqual([]);
			const refused = odin(wt, "approve", "check", ".odin/none.md");
			expect(refused.exitCode).toBe(2);
			expect(refused.diagnostics.join("\n")).toContain(UNTOLD);
		},
		TIMEOUT,
	);

	it(
		"a worktree of a submodule: one diagnostic",
		() => {
			const dir = temp();
			const source = initRepo(`${dir}/source`);
			const parent = initRepo(`${dir}/parent`);
			const add = ["submodule", "add", "-q", source, "sub"];
			git(parent, "-c", "protocol.file.allow=always", ...add);
			const wt = `${dir}/wt`;
			git(`${parent}/sub`, "worktree", "add", "-q", "-b", "feat/x", wt);
			const { diagnostics } = odin(wt, "lessons", "check");
			expect(diagnostics.join("\n")).toContain(UNTOLD);
			expect(diagnostics).toHaveLength(1);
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
		"the secret-read guard's advice names the config file that counts",
		() => {
			const shared = solo({ secrets: {} });
			put(shared.wt, ".env", "A=1\n");
			const advice = (cwd) => readEnv(cwd)?.reason;
			expect(advice(shared.wt)).toContain(
				`add to ${shared.main}/${CONFIG}: {"secrets"`,
			);
			put(shared.wt, CONFIG, configText({}));
			expect(advice(shared.wt)).toContain(`add to ${shared.wt}/${CONFIG}: `);

			const none = solo(null);
			put(none.wt, ".env", "A=1\n");
			expect(advice(none.wt)).toContain(`add to ${none.wt}/${CONFIG}: `);

			const broken = solo('{"version":2}');
			put(broken.wt, ".env", "A=1\n");
			expect(advice(broken.wt)).toContain(`add to ${broken.main}/${CONFIG}: `);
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
