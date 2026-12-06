// tests/subagent-event.test.mjs — contract tests for how the SubagentStop checks read their
// event (slice S28-subagent-event, D28, B105–B108, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).
// Claude Code sends the agent's text as `last_assistant_message` and a plugin agent's type
// with its prefix (`odin:claim-verifier`); other hosts send `result`.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CITE_CHECK = join(ROOT, "scripts/agent-cite-check.mjs");
const OUTPUT_CHECK = join(ROOT, "hooks/subagent-output-check.mjs");
const CITES =
	"FINDING Q1 | Verified | a.mjs:12\nFINDING Q2 | Verified | b.mjs:3";
const NO_OUTPUT =
	"no agent output in the event (result or last_assistant_message)";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** Spawns one hook with `event` on stdin in a fresh temp cwd holding a claim-verifier agent. */
const run = (args, event) => {
	const cwd = mkdtempSync(join(tmpdir(), "odin-subagent-event-"));
	dirs.push(cwd);
	mkdirSync(join(cwd, "agents"));
	writeFileSync(
		join(cwd, "agents", "claim-verifier.md"),
		"---\neffort: high\n---\n",
	);
	const r = spawnSync(process.execPath, args(cwd), {
		cwd,
		input: JSON.stringify(event),
		encoding: "utf-8",
		env: { ...process.env, ODIN_AGENTS_DIR: join(cwd, "agents") },
	});
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

const citeCheck = (cwd) => [CITE_CHECK, "--root", cwd];
const outputCheck = () => [OUTPUT_CHECK];

describe("S28 cite-check reads Claude Code's event (B107)", () => {
	it("cite-check reads last_assistant_message and reports a missing output", () => {
		const fromClaude = run(citeCheck, {
			agent_type: "odin:claim-verifier",
			last_assistant_message: CITES,
		});
		const fromResult = run(citeCheck, {
			agent_type: "odin:claim-verifier",
			result: CITES,
		});
		expect(fromResult.stdout).not.toBe("");
		expect(fromClaude.stdout).toBe(fromResult.stdout);

		expect(run(citeCheck, { agent_type: "odin:claim-verifier" }).stdout).toBe(
			`[cite-check] claim-verifier: ${NO_OUTPUT} — citations not checked\n`,
		);
		expect(run(citeCheck, { agent_type: "Explore" }).stdout).toBe("");
	});
});

describe("S28 output-check reads Claude Code's event (B108)", () => {
	it("output-check reads prefixed agents and last_assistant_message", () => {
		const short = run(outputCheck, {
			agent_type: "odin:claim-verifier",
			last_assistant_message: "ok",
		});
		expect(short.status).toBe(0);
		expect(short.stderr).toContain(
			'WARNING: agent "odin:claim-verifier" (effort: high) returned suspiciously short output (2 chars).',
		);
		expect(short.stderr).toContain(
			"output missing expected format: FINDING rows",
		);

		const none = run(outputCheck, { agent_type: "odin:claim-verifier" });
		expect(none.status).toBe(0);
		expect(none.stderr).toBe(
			`[odin-hook] WARNING: agent "odin:claim-verifier" — ${NO_OUTPUT}; output checks skipped.\n`,
		);

		const unknown = run(outputCheck, {
			agent_type: "odin:unknown-agent",
			last_assistant_message: "ok",
		});
		expect(unknown.status).toBe(0);
		expect(unknown.stderr).toBe("");
	});
});

// ---- S28 revision 2: one odin: prefix rule for every hook (B109–B112) ----------

const GUARD = join(ROOT, "hooks/enforce-readonly-agent.mjs");
const AUTO_APPROVE = join(ROOT, "hooks/auto-approve-readonly.mjs");
const MODEL_CHECK = join(ROOT, "hooks/validate-agent-model.mjs");

/** Spawns `hook` with `event` and an agents folder holding the revision-2 test agents. */
const runHook = (hook, event) => {
	const cwd = mkdtempSync(join(tmpdir(), "odin-subagent-prefix-"));
	dirs.push(cwd);
	const agents = join(cwd, "agents");
	mkdirSync(agents);
	writeFileSync(join(agents, "ro-agent.md"), "---\ntools: Read, Grep\n---\n");
	writeFileSync(
		join(agents, "precedent-locator.md"),
		"---\ntools: Read, Grep, Glob, Bash\n---\n",
	);
	writeFileSync(join(agents, "no-model-agent.md"), "---\neffort: high\n---\n");
	writeFileSync(join(agents, "claim-verifier.md"), "---\neffort: high\n---\n");
	// A real file one level up, so `odin:../ro-agent` would reach it without the safety check
	// (pin added after S28 mutation, developer choice).
	writeFileSync(
		join(cwd, "ro-agent.md"),
		"---\ntools: Read\neffort: high\n---\n",
	);
	const r = spawnSync(process.execPath, [hook], {
		cwd,
		input: JSON.stringify(event),
		encoding: "utf-8",
		env: { ...process.env, ODIN_AGENTS_DIR: agents },
	});
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const decisionOf = (stdout) =>
	stdout.trim() ? JSON.parse(stdout.trim()) : null;

describe("S28 revision 2: prefixed agents in every hook (B109–B112)", () => {
	it("the read-only guard reads prefixed agents", () => {
		const write = decisionOf(
			runHook(GUARD, { agent_type: "odin:ro-agent", tool_name: "Write" })
				.stdout,
		);
		expect(write?.hookSpecificOutput.permissionDecision).toBe("deny");
		expect(write?.hookSpecificOutput.permissionDecisionReason).toContain(
			'"Write" blocked: agent "odin:ro-agent" is read-only',
		);
		const bash = (command) =>
			runHook(GUARD, {
				agent_type: "odin:precedent-locator",
				tool_name: "Bash",
				tool_input: { command },
			}).stdout;
		expect(bash("git log --oneline")).toBe("");
		expect(
			decisionOf(bash("git fetch origin"))?.hookSpecificOutput
				.permissionDecision,
		).toBe("deny");
		const bare = decisionOf(
			runHook(GUARD, { agent_type: "ro-agent", tool_name: "Write" }).stdout,
		);
		expect(bare?.hookSpecificOutput.permissionDecision).toBe("deny");
	});

	it("auto-approve reads prefixed agents", () => {
		const read = decisionOf(
			runHook(AUTO_APPROVE, { agent_type: "odin:ro-agent", tool_name: "Read" })
				.stdout,
		);
		expect(read?.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
		expect(read?.hookSpecificOutput.decision.behavior).toBe("allow");
		expect(
			runHook(AUTO_APPROVE, { agent_type: "odin:ro-agent", tool_name: "Write" })
				.stdout,
		).toBe("");
		expect(
			runHook(AUTO_APPROVE, {
				agent_type: "odin:unknown-agent",
				tool_name: "Read",
			}).stdout,
		).toBe("");
	});

	it("the model check reads prefixed agents", () => {
		const r = runHook(MODEL_CHECK, { agent_type: "odin:no-model-agent" });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			`agent "odin:no-model-agent" has no 'model' field`,
		);
	});

	it("non-string and unsafe agent types stay silent", () => {
		const hooks = [
			[OUTPUT_CHECK, {}],
			[GUARD, { tool_name: "Write" }],
			[AUTO_APPROVE, { tool_name: "Read" }],
			[MODEL_CHECK, {}],
		];
		for (const [hook, extra] of hooks) {
			for (const agent_type of [5, {}, "odin:../ro-agent"]) {
				const r = runHook(hook, { agent_type, ...extra });
				expect({ hook, agent_type, ...r }).toEqual({
					hook,
					agent_type,
					status: 0,
					stdout: "",
					stderr: "",
				});
			}
		}
	});
});

// Pins added after S28 mutation (developer choice "Add tests + fix, unreviewed").
describe("S28 mutation pins", () => {
	it("strips only a leading odin: prefix", async () => {
		const { bareAgentName } = await import("../hooks/_shared.mjs");
		expect(bareAgentName("odin:ro-agent")).toBe("ro-agent");
		expect(bareAgentName("ro-agent")).toBe("ro-agent");
		expect(bareAgentName("xodin:ro-agent")).toBe("xodin:ro-agent");
		expect(bareAgentName("other:odin:ro-agent")).toBe("other:odin:ro-agent");
		expect(bareAgentName(5)).toBe(5);
	});
});
