// validate-agent-model.test.mjs — golden-fixture test for validate-agent-model.mjs.
// Builds a throwaway plugin root with agent .md files in various states (missing model,
// missing effort, alignment mismatches, over-provisioning) and asserts hook stderr output.
//
//   npx vitest run tests/validate-agent-model.test.mjs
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
	"validate-agent-model.mjs",
);

const runHook = (repo, stdin) =>
	spawnSync("node", [HOOK], {
		cwd: repo,
		input: JSON.stringify(stdin),
		encoding: "utf-8",
		stdio: "pipe",
		env: { ...process.env, ODIN_AGENTS_DIR: join(repo, "agents") },
	});

describe("validate-agent-model", () => {
	// --- Test 1: no agent_type — exits silently ---------------------------------
	it(
		"no agent_type: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-none-"));
			try {
				const { stderr } = runHook(repo, {});
				assert.equal(stderr.trim(), "", "no agent_type: no stderr");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: missing model — warns ------------------------------------------
	it(
		"missing model: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-nomodel-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\neffort: high\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.match(
					stderr,
					/WARNING: agent "test-agent" has no 'model' field/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: model present, no effort — notes --------------------------------
	it(
		"no effort: notes",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-noeff-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: sonnet\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.match(
					stderr,
					/NOTE: agent "test-agent" has model "sonnet" but no 'effort' field/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: low effort + haiku — silent (valid) ----------------------------
	it(
		"low effort + haiku: silent (valid)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-low-ok-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: haiku\neffort: low\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.equal(
					stderr.trim(),
					"",
					`low+haiku should be silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: high effort + haiku — warns (under-provisioned) -----------------
	it(
		"high effort + haiku: warns (under-provisioned)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-under-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: haiku\neffort: high\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.match(
					stderr,
					/WARNING: agent "test-agent" has model "haiku".*expects sonnet or opus/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: xhigh + opus — silent (valid) ----------------------------------
	it(
		"xhigh effort + opus: silent (valid)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-xhi-ok-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: opus\neffort: xhigh\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.equal(
					stderr.trim(),
					"",
					`xhigh+opus should be silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: low effort + opus — notes (over-provisioned) -------------------
	it(
		"low effort + opus: notes (over-provisioned)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-over-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: opus\neffort: low\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.match(
					stderr,
					/NOTE: agent "test-agent" has effort "low" but model "opus".*Consider downgrading/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: not an odin agent (no agents dir) — silent ---------------------
	it(
		"non-odin agent: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-noodin-"));
			try {
				const { stderr } = runHook(repo, { agent_type: "external-agent" });
				assert.equal(stderr.trim(), "", "non-odin agent: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: medium effort + sonnet — silent (valid) ------------------------
	it(
		"medium effort + sonnet: silent (valid)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-med-ok-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				writeFileSync(
					join(repo, "agents", "test-agent.md"),
					`---\nmodel: sonnet\neffort: medium\n---\n`,
				);
				const { stderr } = runHook(repo, { agent_type: "test-agent" });
				assert.equal(
					stderr.trim(),
					"",
					`medium+sonnet should be silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 10: stdin parse failure — silent ----------------------------------
	it(
		"invalid stdin: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "vam-badstdin-"));
			try {
				mkdirSync(join(repo, "agents"), { recursive: true });
				const { stderr } = runHook(repo, {}); // empty input (no JSON) — hook's readFileSync(0) gets ""
				assert.equal(stderr.trim(), "", "bad stdin: silent exit");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
