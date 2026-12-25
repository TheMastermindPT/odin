// session-state-restore.mjs — SessionStart(matcher: compact) hook for odin.
//
// After context compaction, reads the preserved session state and prints
// a concise summary to stdout so Claude can pick up where it left off.
// Registered on SessionStart with the "compact" matcher because SessionStart
// stdout is added to Claude's context; PostCompact stdout is not (the hooks
// reference classifies PostCompact as side-effects-only).
// Always exits 0 — missing state is not an error.

import { existsSync, readFileSync } from "node:fs";

import { sessionStatePath } from "../skills/_shared/session-state-path.mjs";
import { projectRoot, sanitizeForContext, tellClaude } from "./_shared.mjs";

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const STATE_FILE = sessionStatePath(projectRoot());

function main() {
	if (!existsSync(STATE_FILE)) {
		process.stderr.write("[odin-hook] No preserved session state found.\n");
		process.exit(0);
		return;
	}

	let state;
	try {
		state = JSON.parse(readFileSync(STATE_FILE, "utf-8"));
	} catch {
		// A state file that exists but cannot be read is told to Claude, not dropped like a
		// missing one (degrade-distinguishes-broken).
		tellClaude(
			"SessionStart",
			"[odin-hook] The preserved session state file is corrupt; nothing was restored.",
		);
		process.exit(0);
		return;
	}

	const age = Date.now() - new Date(state.compactedAt).getTime();
	const ageStr =
		age < 60000
			? "just now"
			: age < 3600000
				? `${Math.round(age / 60000)}m ago`
				: `${Math.round(age / 3600000)}h ago`;

	// Values below come from git output and the project path persisted to the state
	// file; they land in Claude's context via SessionStart stdout, so sanitize each one so a
	// hostile branch name or crafted state file cannot inject newlines/instructions.
	process.stdout.write(`\
[odin] Session restored (compacted ${ageStr})
  Branch:  ${sanitizeForContext(state.git?.branch || "unknown")}
  Commit:  ${sanitizeForContext(state.git?.commit || "unknown")}
  Project: ${sanitizeForContext(state.project || PROJECT_DIR)}
`);

	process.stdout.write("\n");
	process.exit(0);
}

main();
