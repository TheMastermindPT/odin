// fence-dup-cpd-cache.test.mjs — hooks/fence-duplication-check.mjs remembers, per Claude
// session, that no cpd was found (hooks/_cpd-absent.mjs, under
// `<git-common-dir>/odin/cpd-absent/`): the first artifact edit of a session probes and
// warns SKIPPED, later edits in that session neither probe nor warn, a new session
// probes again, an ODIN_CPD_BIN override is never cached, and a cache that cannot be
// written falls back to probing and warning, saying why.
//
//   npx vitest run tests/fence-dup-cpd-cache.test.mjs

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCommand } from "../skills/_shared/spawn-tool.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

const TIMEOUT = scaled(60_000);
const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"fence-duplication-check.mjs",
);
const FENCE = "```javascript\nexport const x = (a) => a + 1;\n```\n";
const SKIPPED = /Duplication check SKIPPED for p\.md/;

const dirs = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A git repository with one artifact holding a javascript fence; its path and plan. */
const project = () => {
	const base = mkdtempSync(join(tmpdir(), "odin-cpd-cache-"));
	dirs.push(base);
	const dir = initRepo(join(base, "proj"));
	const plan = join(dir, ".odin", "artifacts", "plans", "p.md");
	mkdirSync(dirname(plan), { recursive: true });
	writeFileSync(plan, `# Plan\n\n${FENCE}`);
	return { base, dir, plan };
};

const event = (plan, session_id) => ({
	session_id,
	hook_event_name: "PostToolUse",
	tool_name: "Edit",
	tool_input: { file_path: plan },
});

const cacheDir = (dir) =>
	join(
		git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		"odin",
		"cpd-absent",
	);

const gitBinDir = () =>
	dirname(
		process.platform === "win32"
			? resolveCommand("git")
			: spawnSync("sh", ["-c", "command -v git"], {
					encoding: "utf-8",
				}).stdout.trim(),
	);

/** A folder holding only git (a link to it on POSIX, where git's own folder, such as
    /usr/bin, may also hold a globally installed jscpd); git's own folder on Windows. */
const gitOnlyDir = (base) => {
	if (process.platform === "win32") return gitBinDir();
	const bin = join(base, "git-only");
	mkdirSync(bin, { recursive: true });
	// The hook runs more than once per test on the same base: link git once.
	if (!existsSync(join(bin, "git")))
		symlinkSync(join(gitBinDir(), "git"), join(bin, "git"));
	return bin;
};

/** The hook run as Claude Code runs it, with real cpd discovery and no cpd anywhere it
    looks: node by its absolute path, a PATH of only git (never node's folder, where a
    global npm install puts jscpd), and no global npm folder. */
const runHook = (base, dir, input) => {
	const empty = join(base, "empty");
	mkdirSync(empty, { recursive: true });
	const path = gitOnlyDir(base);
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(input),
		encoding: "utf-8",
		env: {
			...process.env,
			PATH: path,
			Path: path,
			APPDATA: empty,
			HOME: empty,
			USERPROFILE: empty,
			CLAUDE_PROJECT_DIR: dir,
			ODIN_CPD_BIN: "",
		},
	});
	expect(res.status, res.stderr).toBe(0);
	return toldClaude("PostToolUse", res.stdout);
};

const load = async () => import(pathToFileURL(HOOK).href);

describe("fence-duplication-check: cpd absent is told once per session", () => {
	it(
		"the first edit warns; a second edit in the same session is silent; a new session warns again",
		async () => {
			const { dir, plan } = project();
			vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
			vi.stubEnv("ODIN_CPD_BIN", "");
			const { runFenceCheck } = await load();
			// No cpd, whatever this machine has installed: discovery is replaced.
			const deps = { findCpd: () => null };
			expect(runFenceCheck(event(plan, "session-a"), deps)).toMatch(SKIPPED);
			expect(runFenceCheck(event(plan, "session-a"), deps)).toBe("");
			expect(runFenceCheck(event(plan, "session-b"), deps)).toMatch(SKIPPED);
		},
		TIMEOUT,
	);

	it(
		"real discovery in the hook process finds no cpd where none is, and caches that",
		() => {
			const { base, dir, plan } = project();
			expect(runHook(base, dir, event(plan, "session-a"))).toMatch(SKIPPED);
			expect(runHook(base, dir, event(plan, "session-a"))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"a second edit in the same session never probes for cpd",
		async () => {
			const { dir, plan } = project();
			vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
			vi.stubEnv("ODIN_CPD_BIN", "");
			const { runFenceCheck } = await load();
			const findCpd = vi.fn(() => null);
			expect(runFenceCheck(event(plan, "s1"), { findCpd })).toMatch(SKIPPED);
			expect(runFenceCheck(event(plan, "s1"), { findCpd })).toBe("");
			expect(findCpd).toHaveBeenCalledTimes(1);
			expect(runFenceCheck(event(plan, "s2"), { findCpd })).toMatch(SKIPPED);
			expect(findCpd).toHaveBeenCalledTimes(2);
		},
		TIMEOUT,
	);

	it(
		"an ODIN_CPD_BIN override always probes and is never cached",
		async () => {
			const { base, dir, plan } = project();
			vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
			vi.stubEnv("ODIN_CPD_BIN", join(base, "no-such-cpd"));
			const { runFenceCheck } = await load();
			const findCpd = vi.fn(() => null);
			for (let i = 0; i < 2; i++)
				expect(runFenceCheck(event(plan, "s1"), { findCpd })).toMatch(
					/SKIPPED for p\.md: ODIN_CPD_BIN=/,
				);
			expect(findCpd).toHaveBeenCalledTimes(2);
		},
		TIMEOUT,
	);

	it(
		"a cache that cannot be written falls back to probing and warning, and says why",
		async () => {
			const { dir, plan } = project();
			// A file where the cache folder should be: no flag can ever be written there.
			const cache = cacheDir(dir);
			mkdirSync(dirname(cache), { recursive: true });
			writeFileSync(cache, "not a folder\n");
			vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
			vi.stubEnv("ODIN_CPD_BIN", "");
			const { runFenceCheck } = await load();
			const findCpd = vi.fn(() => null);
			for (let i = 0; i < 2; i++) {
				const said = runFenceCheck(event(plan, "s1"), { findCpd });
				expect(said).toMatch(SKIPPED);
				expect(said).toMatch(/cpd-absent .*cannot write/);
			}
			expect(findCpd).toHaveBeenCalledTimes(2);
		},
		TIMEOUT,
	);

	it(
		"writing a flag prunes the flags older than about 7 days",
		async () => {
			const { dir, plan } = project();
			const cache = cacheDir(dir);
			mkdirSync(cache, { recursive: true });
			const old = join(cache, "old.flag");
			const recent = join(cache, "recent.flag");
			writeFileSync(old, "x\n");
			writeFileSync(recent, "x\n");
			const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
			utimesSync(old, eightDaysAgo, eightDaysAgo);
			vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
			vi.stubEnv("ODIN_CPD_BIN", "");
			const { runFenceCheck } = await load();
			runFenceCheck(event(plan, "s1"), { findCpd: () => null });
			const left = readdirSync(cache);
			expect(left).toContain("recent.flag");
			expect(left).not.toContain("old.flag");
			expect(left).toHaveLength(2);
		},
		TIMEOUT,
	);
});
