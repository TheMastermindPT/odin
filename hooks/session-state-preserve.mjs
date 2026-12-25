// session-state-preserve.mjs — PreCompact hook for odin.
//
// Before context compaction, serializes the current odin session context
// to a state file so PostCompact can re-inject it. Captures:
//   - Current working directory / project root
//   - Git context
//   - Timestamp
//
// State file: <project>/.odin/.claude/session-state.json (session-state-path.mjs).
// Non-blocking — always exits 0.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sessionStatePath } from "../skills/_shared/session-state-path.mjs";
import { projectRoot } from "./_shared.mjs";

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const STATE_FILE = sessionStatePath(projectRoot());
const STATE_DIR = dirname(STATE_FILE);

function safeGit(args, fb = "") {
	try {
		return execFileSync("git", args, {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 5000,
			cwd: PROJECT_DIR,
		}).trim();
	} catch {
		return fb;
	}
}

function main() {
	mkdirSync(STATE_DIR, { recursive: true });

	const state = {
		compactedAt: new Date().toISOString(),
		project: PROJECT_DIR,
		git: {
			branch: safeGit(["branch", "--show-current"], "unknown"),
			commit: safeGit(["rev-parse", "--short", "HEAD"], "unknown"),
			root: safeGit(["rev-parse", "--show-toplevel"], PROJECT_DIR),
		},
	};

	writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
	process.stderr.write(
		`[odin-hook] Session state preserved (${state.git.commit}).\n`,
	);
	process.exit(0);
}

main();
