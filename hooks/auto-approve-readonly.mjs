// auto-approve-readonly.mjs — PermissionRequest hook for odin.
//
// Fires when a permission dialog would appear. If the request comes from
// an odin subagent and the tool is read-only (Read, Glob, Grep, WebSearch or
// WebFetch, matched by EXACT name — or a Bash command that keeps the agent's
// read-only allowlist in _shared.mjs), returns an "allow" decision so the
// user isn't bombarded with permission dialogs during parallel agent dispatch
// (e.g., architectural-review dispatching 7 lens agents simultaneously).
//
// For mutation tools or main-session calls, exits 0 to let the normal
// permission flow handle it.
//
// Reads PermissionRequest JSON from stdin. Answers with the PermissionRequest
// decision shape — hookSpecificOutput.decision.behavior — per the hooks
// reference (permissionDecision is the PreToolUse shape, not this event's).

import { readFileSync } from "node:fs";

import {
	agentFilePath,
	keepsBashAllowlist,
	readAgentFrontmatter,
} from "./_shared.mjs";

// Auto-approvable read-only tools, matched by EXACT name. Matching the full name —
// never a base-name suffix — is deliberate: an MCP tool whose name merely ends in a
// read-only name (e.g. "mcp__someserver__Read") must NOT auto-approve.
const READONLY_TOOLS = new Set([
	"Read",
	"Glob",
	"Grep",
	"WebSearch",
	"WebFetch",
]);

const isReadonly = (toolName) => READONLY_TOOLS.has(toolName);

/** A Bash call is read-only only for an agent whose definition grants Bash and whose
    shared allowlist (_shared.mjs BASH_ALLOWLIST) the command keeps: the same check
    enforce-readonly-agent denies by, so nothing it would deny is ever approved. */
const isReadonlyBash = (agentType, input) => {
	if (input.tool_name !== "Bash") return false;
	const tools = String(readAgentFrontmatter(agentType)?.tools ?? "")
		.split(",")
		.map((t) => t.trim());
	return (
		tools.includes("Bash") &&
		keepsBashAllowlist(agentType, String(input.tool_input?.command ?? ""))
	);
};

/** True for a read-only tool, or a Bash call the agent's read-only allowlist keeps. */
const isApprovable = (agentType, input) =>
	Boolean(input.tool_name) &&
	(isReadonly(input.tool_name) || isReadonlyBash(agentType, input));

function main() {
	let input;
	try {
		const raw = readFileSync(0, "utf-8").trim();
		if (!raw) {
			process.exit(0);
			return;
		}
		input = JSON.parse(raw);
	} catch {
		process.exit(0);
		return;
	}

	const agentType = input.agent_type;

	// Only auto-approve for odin subagents, not the main session
	if (!agentType) {
		process.exit(0);
		return;
	}

	// Verify this is actually an odin agent (has a definition file). agentFilePath
	// validates agent_type before touching the filesystem, so a traversal-crafted
	// agent_type can never probe outside the agents directory.
	if (!agentFilePath(agentType)) {
		process.exit(0);
		return;
	}

	// Only auto-approve read-only tools
	if (!isApprovable(agentType, input)) {
		process.exit(0);
		return;
	}

	// Auto-approve: PermissionRequest answers with decision.behavior
	process.stdout.write(
		`${JSON.stringify({
			hookSpecificOutput: {
				hookEventName: "PermissionRequest",
				decision: { behavior: "allow" },
			},
		})}\n`,
	);
}

main();
