// session-state-preserve.test.mjs — golden-fixture test for session-state-preserve.mjs.
// Points CLAUDE_PROJECT_DIR at a throwaway dir and asserts the state file shape
// and non-blocking exit.
//
//   npx vitest run tests/session-state-preserve.test.mjs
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"session-state-preserve.mjs",
);

const runHook = (projectDir) =>
	spawnSync("node", [HOOK], {
		cwd: projectDir,
		input: "{}",
		encoding: "utf-8",
		stdio: "pipe",
		env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
	});

const stateFile = (projectDir) =>
	join(projectDir, ".odin", ".claude", "session-state.json");

describe("session-state-preserve", () => {
	// --- Test 1: bare project (no git, no prior batches) — writes valid state ----
	it(
		"bare project: valid state file written, exit 0",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "ssp-bare-"));
			try {
				const { stderr, status } = runHook(repo);
				assert.equal(status, 0, "bare: exit 0");
				assert.match(
					stderr,
					/Session state preserved/,
					"bare: confirmation on stderr",
				);
				assert.ok(existsSync(stateFile(repo)), "bare: state file written");
				const state = JSON.parse(readFileSync(stateFile(repo), "utf-8"));
				assert.ok(
					!Number.isNaN(new Date(state.compactedAt).getTime()),
					"bare: compactedAt is a valid timestamp",
				);
				assert.equal(state.project, repo, "bare: project recorded");
				assert.ok(
					state.git && typeof state.git.branch === "string",
					"bare: git.branch present (fallback ok)",
				);
				assert.equal(
					state.agentActivity,
					undefined,
					"bare: no agent-activity section",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"a session that started in a subfolder: the state goes to the repository's root",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "ssp-sub-"));
			try {
				mkdirSync(join(repo, ".git"));
				mkdirSync(join(repo, "src"));
				assert.equal(runHook(join(repo, "src")).status, 0);
				assert.ok(existsSync(stateFile(repo)), "state at the root");
				assert.ok(!existsSync(join(repo, "src", ".odin")), "none below it");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: a leftover agent-batch state file — not read -------------------
	it(
		"leftover agent-batch state: not carried into the snapshot",
		() => {
			// Only the removed cross-agent-consistency hook ever wrote this file; a
			// project that ran it may still hold one.
			const repo = mkdtempSync(join(tmpdir(), "ssp-batch-"));
			try {
				mkdirSync(join(repo, ".odin", ".claude"), { recursive: true });
				writeFileSync(
					join(repo, ".odin", ".claude", "agent-batch-state.json"),
					JSON.stringify({
						batches: [{ agentCount: 5, filesTouched: ["a.ts", "b.ts"] }],
					}),
				);
				const { status } = runHook(repo);
				assert.equal(status, 0, "batch: exit 0");
				const raw = readFileSync(stateFile(repo), "utf-8");
				assert.equal(
					JSON.parse(raw).agentActivity,
					undefined,
					"batch: no agent-activity section",
				);
				assert.doesNotMatch(raw, /a\.ts/, "batch: no batch files carried");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
