// session-state-path.mjs — the single owner of where the compaction snapshot lives:
// hooks/session-state-preserve.mjs writes it, hooks/session-state-restore.mjs reads it
// back after a compaction, and `odin status` (src/status-activity.ts) shows it.
//
// Pure: no side effect on import (the hooks run as soon as they are imported).
//
// Importable: SESSION_STATE_FILE, sessionStatePath. Pure Node built-ins.

import { join } from "node:path";

/** The snapshot, relative to the project's top folder, with `/` separators. */
export const SESSION_STATE_FILE = ".odin/.claude/session-state.json";

/** The snapshot's absolute path in the project at `projectDir`. */
export const sessionStatePath = (projectDir) =>
	join(projectDir, ...SESSION_STATE_FILE.split("/"));
