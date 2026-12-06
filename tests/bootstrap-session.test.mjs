// bootstrap-session.test.mjs — golden-fixture test for bootstrap-session.mjs.
// Spawns the hook and asserts it always exits 0 with two context lines on
// stdout (now.mjs + git-context.mjs output, or their fallback markers), plus one
// warning line when Claude Code settings also enable the rpiv plugin.
//
//   npx vitest run tests/bootstrap-session.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"bootstrap-session.mjs",
);

describe("bootstrap-session", () => {
	// --- Test 1: runs from the repo — emits timestamp + git context ---------------
	it(
		"repo run: timestamp + git context on stdout, exit 0",
		() => {
			const { stdout, status } = spawnSync("node", [HOOK], {
				encoding: "utf-8",
				stdio: "pipe",
				input: "{}",
			});
			assert.equal(status, 0, "repo: exit 0");
			const lines = stdout.trim().split("\n").filter(Boolean);
			assert.ok(
				lines.length >= 2,
				`repo: expected >=2 context lines, got ${lines.length}`,
			);
			// First line is now.mjs output (ISO timestamp + slug) or its fallback marker.
			assert.ok(
				/\d{4}-\d{2}-\d{2}T/.test(lines[0]) || lines[0].includes("[odin]"),
				`repo: first line is timestamp or fallback, got: ${lines[0]}`,
			);
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: runs from a non-repo cwd — still exits 0, still 2 sections -------
	it(
		"non-repo cwd: non-blocking, fallback output",
		() => {
			const scratch = mkdtempSync(join(tmpdir(), "bs-nogit-"));
			try {
				const { stdout, status } = spawnSync("node", [HOOK], {
					cwd: scratch,
					encoding: "utf-8",
					stdio: "pipe",
					input: "{}",
				});
				assert.equal(status, 0, "non-repo: exit 0 (non-blocking)");
				assert.ok(
					stdout.trim().length > 0,
					"non-repo: still emits context or fallback",
				);
			} finally {
				rmSync(scratch, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});

describe("bootstrap-session: rpiv co-install warning", () => {
	const WARNING =
		"[odin] The rpiv plugin is also enabled here. Both plugins' hooks will run (duplicate read-only checks and approval prompts). Enable only one per project.";
	const dirs = [];
	afterEach(() => {
		for (const dir of dirs.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});
	const temp = (prefix) => {
		const dir = mkdtempSync(join(tmpdir(), prefix));
		dirs.push(dir);
		return dir;
	};
	const enabled = (value) =>
		JSON.stringify({ enabledPlugins: { "rpiv@rpiv-local": value } });

	/** The hook's stdout and status with each of `files` ({ user, project, local })
	    written as that settings file; the others are absent. */
	const runWith = (files) => {
		const home = temp("odin-claude-home-");
		const project = temp("odin-project-");
		mkdirSync(join(project, ".claude"));
		const paths = {
			user: join(home, "settings.json"),
			project: join(project, ".claude", "settings.json"),
			local: join(project, ".claude", "settings.local.json"),
		};
		for (const [where, text] of Object.entries(files))
			writeFileSync(paths[where], text);
		const { stdout, status } = spawnSync("node", [HOOK], {
			cwd: project,
			encoding: "utf-8",
			stdio: "pipe",
			input: "{}",
			env: {
				...process.env,
				ODIN_CLAUDE_HOME: home,
				CLAUDE_PROJECT_DIR: project,
			},
		});
		return { status, lines: stdout.split("\n"), paths };
	};
	const warnings = ({ lines }) => lines.filter((line) => line.includes("rpiv"));

	it.each(["user", "project", "local"])(
		"warns once when %s settings enable rpiv",
		(where) => {
			const result = runWith({ [where]: enabled(true) });
			expect.soft(result.status).toBe(0);
			expect.soft(warnings(result)).toEqual([WARNING]);
		},
		TEST_TIMEOUT,
	);

	it(
		"warns once when several settings files enable rpiv",
		() => {
			const result = runWith({
				user: enabled(true),
				project: enabled(true),
				local: enabled(true),
			});
			expect(warnings(result)).toEqual([WARNING]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"disabled",
			{ user: enabled(false), project: enabled(false), local: enabled(false) },
		],
		["absent", {}],
		[
			"another plugin enabled",
			{
				user: JSON.stringify({
					enabledPlugins: { "odin@odin-local": true, "xrpiv@m": true },
				}),
			},
		],
		["a truthy non-true value", { user: enabled("true") }],
		["invalid JSON", { user: "{not json", project: "[", local: "" }],
		[
			"no enabledPlugins object",
			{
				user: JSON.stringify({ enabledPlugins: ["rpiv@rpiv-local"] }),
				project: "null",
			},
		],
	])(
		"stays silent when rpiv is %s",
		(_label, files) => {
			const result = runWith(files);
			expect.soft(result.status).toBe(0);
			expect.soft(warnings(result)).toEqual([]);
			expect
				.soft(result.lines.filter(Boolean).length)
				.toBeGreaterThanOrEqual(2);
		},
		TEST_TIMEOUT,
	);

	// Claude Code merges settings user -> project -> local, last value per key winning.
	it.each([
		[
			"user on, project off",
			{ user: enabled(true), project: enabled(false) },
			[],
		],
		["user on, local off", { user: enabled(true), local: enabled(false) }, []],
		[
			"user on, project off, local on",
			{ user: enabled(true), project: enabled(false), local: enabled(true) },
			[WARNING],
		],
		[
			"user off, project on",
			{ user: enabled(false), project: enabled(true) },
			[WARNING],
		],
		[
			"user on, project names it with a non-boolean",
			{ user: enabled(true), project: enabled("false") },
			[WARNING],
		],
	])(
		"follows settings precedence: %s",
		(_label, files, expected) => {
			expect(warnings(runWith(files))).toEqual(expected);
		},
		TEST_TIMEOUT,
	);

	it(
		"still warns from a later file when an earlier one is invalid JSON",
		() => {
			expect(
				warnings(runWith({ user: "{not json", local: enabled(true) })),
			).toEqual([WARNING]);
		},
		TEST_TIMEOUT,
	);

	it(
		"never changes a settings file",
		() => {
			const files = {
				user: `${enabled(true)}\n`,
				project: `${enabled(false)}\n`,
				local: "{not json",
			};
			const { paths } = runWith(files);
			for (const [where, text] of Object.entries(files))
				expect.soft(readFileSync(paths[where], "utf-8"), where).toBe(text);
		},
		TEST_TIMEOUT,
	);
});

// Odin is tested on Node.js 24: an older (or unreadable) version is warned about,
// once, and the session still starts (exit 0).
describe("bootstrap-session: Node.js version warning", () => {
	const runOn = (version) =>
		spawnSync("node", [HOOK], {
			encoding: "utf-8",
			stdio: "pipe",
			input: "{}",
			env: { ...process.env, ODIN_NODE_VERSION: version },
		});
	const nodeLines = (res) =>
		res.stdout
			.split("\n")
			.filter((line) => line.includes("Odin needs Node.js"));

	it.each(["22.11.0", "v20.0.0", "23.9.1"])(
		"warns once on Node.js %s",
		(version) => {
			const res = runOn(version);
			expect(res.status).toBe(0);
			expect(nodeLines(res)).toEqual([
				`[odin] Odin needs Node.js 24 or newer; this session runs Node.js ${version}. Some Odin helpers may fail until Node.js is updated.`,
			]);
		},
		TEST_TIMEOUT,
	);

	it.each(["24.0.0", "24.21.0", "26.1.0"])(
		"stays silent on Node.js %s",
		(version) => {
			const res = runOn(version);
			expect(res.status).toBe(0);
			expect(nodeLines(res)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"says when the version cannot be read, never that it is fine",
		() => {
			const res = runOn("garbage");
			expect(res.status).toBe(0);
			expect(nodeLines(res)).toEqual([
				"[odin] Odin needs Node.js 24 or newer; this session runs an unreadable Node.js version (garbage). Some Odin helpers may fail until Node.js is updated.",
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("bootstrap-session: project folder and node binary", () => {
	const dirs = [];
	afterEach(() => {
		for (const dir of dirs.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});
	const temp = (prefix) => {
		const dir = mkdtempSync(join(tmpdir(), prefix));
		dirs.push(dir);
		return dir;
	};
	/** A repository checked out on `branch`. */
	const repoOn = (branch) => {
		const repo = initRepo(join(temp("bs-repo-"), "r"));
		git(repo, "checkout", "-q", "-b", branch);
		return repo;
	};
	const withoutPath = (env) =>
		Object.fromEntries(
			Object.entries(env).filter(([key]) => key.toUpperCase() !== "PATH"),
		);
	/** The folder holding git, so a PATH can carry git and nothing else. */
	const gitDir = () =>
		(process.env.PATH ?? process.env.Path ?? "")
			.split(delimiter)
			.find((dir) =>
				["git", "git.exe"].some((name) => existsSync(join(dir, name))),
			);
	const runHook = ({ input, cwd, env = {} }) =>
		spawnSync(process.execPath, [HOOK], {
			cwd,
			encoding: "utf-8",
			stdio: "pipe",
			input: JSON.stringify(input),
			env: { ...process.env, CLAUDE_PROJECT_DIR: "", ...env },
		});

	it(
		"reads git context in the hook input's cwd, before CLAUDE_PROJECT_DIR",
		() => {
			const repo = repoOn("feat/from-input");
			const other = repoOn("feat/from-env");
			const res = runHook({
				input: { hook_event_name: "SessionStart", cwd: repo },
				cwd: temp("bs-elsewhere-"),
				env: { CLAUDE_PROJECT_DIR: other },
			});
			expect(res.status).toBe(0);
			expect(res.stdout).toContain("branch: feat/from-input");
		},
		TEST_TIMEOUT,
	);

	it(
		"falls back to CLAUDE_PROJECT_DIR, then to its own cwd",
		() => {
			const fromEnv = runHook({
				input: { hook_event_name: "SessionStart" },
				cwd: temp("bs-elsewhere-"),
				env: { CLAUDE_PROJECT_DIR: repoOn("feat/from-env") },
			});
			expect(fromEnv.stdout).toContain("branch: feat/from-env");
			const fromCwd = runHook({
				input: { hook_event_name: "SessionStart" },
				cwd: repoOn("feat/from-cwd"),
			});
			expect(fromCwd.stdout).toContain("branch: feat/from-cwd");
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the co-install settings of the hook input's cwd",
		() => {
			const project = temp("bs-project-");
			mkdirSync(join(project, ".claude"));
			writeFileSync(
				join(project, ".claude", "settings.json"),
				JSON.stringify({ enabledPlugins: { "rpiv@rpiv-local": true } }),
			);
			const res = runHook({
				input: { hook_event_name: "SessionStart", cwd: project },
				cwd: temp("bs-elsewhere-"),
				env: {
					ODIN_CLAUDE_HOME: temp("bs-home-"),
					CLAUDE_PROJECT_DIR: temp("bs-other-"),
				},
			});
			expect(res.stdout).toContain("The rpiv plugin is also enabled here");
		},
		TEST_TIMEOUT,
	);

	it(
		"runs its helpers with its own node when PATH has none",
		() => {
			const repo = repoOn("feat/no-node");
			const res = runHook({
				input: { hook_event_name: "SessionStart", cwd: repo },
				cwd: repo,
				env: { ...withoutPath(process.env), PATH: gitDir() },
			});
			expect(res.status).toBe(0);
			expect(res.stdout).not.toContain("unavailable");
			expect(res.stdout).toContain("branch: feat/no-node");
		},
		TEST_TIMEOUT,
	);
});
