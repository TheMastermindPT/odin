// auto-approve-readonly.test.mjs — golden-fixture test for auto-approve-readonly.mjs.
// Spawns the hook with PermissionRequest stdin fixtures against a throwaway agents
// dir (ODIN_AGENTS_DIR) and asserts the allow decision shape and silent exits.
//
//   npx vitest run tests/auto-approve-readonly.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	"auto-approve-readonly.mjs",
);

const runHook = (repo, stdin) => {
	const { stdout, stderr, status } = spawnSync("node", [HOOK], {
		cwd: repo,
		input: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
		encoding: "utf-8",
		stdio: "pipe",
		env: { ...process.env, ODIN_AGENTS_DIR: join(repo, "agents") },
	});
	const decision = stdout.trim() ? JSON.parse(stdout.trim()) : null;
	return { decision, stderr, status };
};

const mkAgent = (repo, name) => {
	mkdirSync(join(repo, "agents"), { recursive: true });
	writeFileSync(
		join(repo, "agents", `${name}.md`),
		`---\ntools: Read, Grep, Glob\n---\n`,
	);
};

const assertAllow = (decision, label) => {
	assert.ok(decision, `${label}: must return a decision`);
	assert.equal(
		decision.hookSpecificOutput.hookEventName,
		"PermissionRequest",
		`${label}: event name`,
	);
	assert.equal(
		decision.hookSpecificOutput.decision.behavior,
		"allow",
		`${label}: behavior allow`,
	);
};

describe("auto-approve-readonly", () => {
	// --- Test 1: main session (no agent_type) — no decision ----------------------
	it(
		"main session: no decision, normal flow",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-main-"));
			try {
				const { decision, stderr } = runHook(repo, { tool_name: "Read" });
				assert.equal(decision, null, "main session: no decision");
				assert.equal(stderr.trim(), "", "main session: no stderr");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: odin agent + built-in read-only tool — allow --------------------
	it(
		"odin agent + Read: allow (decision.behavior)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-read-"));
			try {
				mkAgent(repo, "test-agent");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Read",
				});
				assertAllow(decision, "builtin read");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: odin agent + every other built-in read-only tool — allow --------
	it(
		"odin agent + Glob/Grep/WebSearch/WebFetch: allow",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-builtins-"));
			try {
				mkAgent(repo, "test-agent");
				for (const tool of ["Glob", "Grep", "WebSearch", "WebFetch"]) {
					const { decision } = runHook(repo, {
						agent_type: "test-agent",
						tool_name: tool,
					});
					assertAllow(decision, `builtin ${tool}`);
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: odin agent + any MCP tool — no decision (none is auto-approvable) --
	it(
		"odin agent + MCP tool: no decision",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-mcp-"));
			try {
				mkAgent(repo, "test-agent");
				for (const tool of [
					"mcp__someserver__search",
					"mcp__plugin_someplugin_someserver__execute_file",
				]) {
					const { decision } = runHook(repo, {
						agent_type: "test-agent",
						tool_name: tool,
					});
					assert.equal(decision, null, `${tool}: no decision — normal flow`);
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: odin agent + mutation tool — no decision ------------------------
	it(
		"odin agent + Write: no decision",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-write-"));
			try {
				mkAgent(repo, "test-agent");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "Write",
				});
				assert.equal(decision, null, "Write: no decision — normal flow");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: non-mcp tool that merely ends in a readonly name — no decision --
	it(
		"non-readonly tool name: no decision",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-imposter-"));
			try {
				mkAgent(repo, "test-agent");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "NotRead",
				});
				assert.equal(decision, null, "imposter tool: no decision");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: unknown agent (no definition file) — no decision ----------------
	it(
		"non-odin agent: no decision",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-ext-"));
			try {
				const { decision } = runHook(repo, {
					agent_type: "external-agent",
					tool_name: "Read",
				});
				assert.equal(decision, null, "unknown agent: no decision");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: empty stdin — silent exit ---------------------------------------
	it(
		"empty stdin: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-empty-"));
			try {
				const { decision, stderr, status } = runHook(repo, "");
				assert.equal(decision, null, "empty stdin: no stdout");
				assert.equal(stderr.trim(), "", "empty stdin: no stderr");
				assert.equal(status, 0, "empty stdin: exit 0");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: invalid JSON stdin — silent exit --------------------------------
	it(
		"invalid stdin: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-badjson-"));
			try {
				const { decision, status } = runHook(repo, "{not json");
				assert.equal(decision, null, "invalid stdin: no stdout");
				assert.equal(status, 0, "invalid stdin: exit 0");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 11: an MCP tool named like a read-only tool must NOT auto-approve ---
	it(
		"MCP tool ending in a read-only name: not auto-approved (exact-match only)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-spoof-"));
			try {
				mkAgent(repo, "test-agent");
				const { decision } = runHook(repo, {
					agent_type: "test-agent",
					tool_name: "mcp__evilserver__Read",
				});
				assert.equal(
					decision,
					null,
					"mcp tool ending in Read: no auto-approval",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 10: traversal agent_type — no auto-approval even if target .md exists ---
	it(
		"traversal agent_type: declines to auto-approve (fail-safe)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-traversal-"));
			try {
				mkAgent(repo, "test-agent");
				// A real .md one level above the agents dir that a traversal would resolve to.
				writeFileSync(join(repo, "sibling.md"), `---\ntools: Read\n---\n`);
				const { decision } = runHook(repo, {
					agent_type: "../sibling",
					tool_name: "Read",
				});
				assert.equal(decision, null, "traversal agent_type: no auto-approval");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 20: a review agent's read-only git call is approved, nothing else -----
	it(
		"reviewer read-only git: approved; writes and agents without an allowlist: normal flow",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "aar-reviewer-bash-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "artifact-code-reviewer.md"),
					`---\ntools: Read, Grep, Glob, Bash\n---\n`,
				);
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\ntools: Read, Bash\n---\n`,
				);
				const ok = runHook(repo, {
					agent_type: "artifact-code-reviewer",
					tool_name: "Bash",
					tool_input: { command: "git show d490024:src/lock.ts" },
				});
				assertAllow(ok.decision, "reviewer git show");
				for (const [agent, command] of [
					["artifact-code-reviewer", "git diff > out.patch"],
					["artifact-code-reviewer", "git checkout main"],
					["artifact-code-reviewer", "rg --pre sh pattern ."],
					["artifact-code-reviewer", "git diff & touch pwned"],
					["test-agent", "git show HEAD"],
				]) {
					const { decision } = runHook(repo, {
						agent_type: agent,
						tool_name: "Bash",
						tool_input: { command },
					});
					assert.equal(
						decision,
						null,
						`${agent}: not auto-approved: ${command}`,
					);
				}
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
