// session-state-restore.test.mjs — golden-fixture test for session-state-restore.mjs.
// Points CLAUDE_PROJECT_DIR at a throwaway dir and asserts the restored-context
// summary on stdout (SessionStart(compact) contract: stdout reaches the model),
// plus a silent missing state and a corrupt state told to Claude.
//
//   npx vitest run tests/session-state-restore.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"session-state-restore.mjs",
);

const runHook = (projectDir) =>
	spawnSync("node", [HOOK], {
		cwd: projectDir,
		input: "{}",
		encoding: "utf-8",
		stdio: "pipe",
		env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
	});

const writeState = (projectDir, state) => {
	mkdirSync(join(projectDir, ".odin", ".claude"), { recursive: true });
	writeFileSync(
		join(projectDir, ".odin", ".claude", "session-state.json"),
		typeof state === "string" ? state : JSON.stringify(state, null, 2),
	);
};

describe("session-state-restore", () => {
	// --- Test 1: no state file — quiet no-op --------------------------------------
	it(
		"missing state file: quiet no-op",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "ssr-none-"));
			try {
				const { stdout, stderr, status } = runHook(repo);
				assert.equal(status, 0, "none: exit 0");
				assert.equal(stdout.trim(), "", "none: nothing injected into context");
				assert.match(
					stderr,
					/No preserved session state/,
					"none: note on stderr",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: valid state — summary printed to stdout --------------------------
	it(
		"valid state: summary printed to stdout for context injection",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "ssr-ok-"));
			try {
				writeState(repo, {
					compactedAt: new Date().toISOString(),
					project: repo,
					git: { branch: "feat/x", commit: "abc1234", root: repo },
					agentActivity: { lastBatchCount: 2, recentFiles: ["x.ts", "y.ts"] },
				});
				const { stdout, status } = runHook(repo);
				assert.equal(status, 0, "ok: exit 0");
				assert.match(
					stdout,
					/\[odin\] Session restored \(compacted just now\)/,
					"ok: banner with age",
				);
				assert.match(stdout, /Branch: {2}feat\/x/, "ok: branch restored");
				assert.match(stdout, /Commit: {2}abc1234/, "ok: commit restored");
				// The recent-files block read a state section only the removed
				// cross-agent-consistency hook ever filled; an old state file keeps it.
				assert.doesNotMatch(
					stdout,
					/Recent files/,
					"ok: no recent-files block",
				);
				assert.doesNotMatch(stdout, /x\.ts/, "ok: no recent file listed");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: corrupt state file — told to Claude, nothing restored --------------
	it(
		"corrupt state file: told to Claude, nothing restored",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "ssr-corrupt-"));
			try {
				writeState(repo, "{broken json");
				const { stdout, status } = runHook(repo);
				assert.equal(status, 0, "corrupt: exit 0");
				const said = toldClaude("SessionStart", stdout);
				assert.match(
					said,
					/session state file is corrupt; nothing was restored/,
					"corrupt: told to Claude",
				);
				assert.doesNotMatch(said, /Session restored/, "corrupt: no banner");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
