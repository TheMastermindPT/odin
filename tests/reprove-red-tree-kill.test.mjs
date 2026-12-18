// tests/reprove-red-tree-kill.test.mjs — a timed-out runner takes its whole process tree
// down. A runner (Playwright with a webServer, pnpm) often starts children of its own;
// killing only the runner left them running, free to write after the after-run checks
// and after the scratch copy is gone. (On Windows the job that reprove-red's own exit
// closes also ends them, so this run is red on POSIX only; spawn-tool.test.mjs shows the
// kill before the call returns on both.)

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { treeRunner } from "./helpers/tree-runner.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "skills/_shared/reprove-red.mjs");
const TEST_TIMEOUT = scaled(60_000);
// Long after the 1 s runner timeout, so a surviving grandchild is seen.
const WRITE_AFTER_MS = 4_000;

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = (prefix) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};

describe("reprove-red: a timeout kills the runner's whole process tree", () => {
	it(
		"a grandchild of a timed-out runner never writes after the run",
		async () => {
			const repo = tempDir("odin-tree-kill-repo-");
			initRepo(repo);
			writeFileSync(join(repo, "a.test.mjs"), "export {};\n");
			git(repo, "add", "-A");
			git(repo, "commit", "-q", "-m", "slice");
			const out = tempDir("odin-tree-kill-out-");
			const marker = join(out, "late.txt");
			const runner = treeRunner(out, marker, WRITE_AFTER_MS);
			const res = spawnSync(
				process.execPath,
				[
					HELPER,
					"--commit",
					"HEAD",
					"--timeout",
					"1",
					"--",
					runner.command,
					...runner.args,
				],
				{
					cwd: repo,
					encoding: "utf-8",
					env: { ...process.env, ...runner.env },
					timeout: scaled(30_000),
				},
			);
			expect(res.stderr).toMatch(/timed out after 1s/);
			await new Promise((done) => setTimeout(done, WRITE_AFTER_MS + 2_000));
			expect(existsSync(marker), "the grandchild wrote after the run").toBe(
				false,
			);
		},
		TEST_TIMEOUT,
	);
});
