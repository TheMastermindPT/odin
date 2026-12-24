// person-dir.mjs: the one folder where odin keeps what belongs to this person on this
// computer, not to a repository: `~/.odin-queue/<host>`, or the folder ODIN_QUEUE_DIR
// names (from `cwd`). `odin queue` keeps its turns there (src/queue-command.ts), and the
// night that this person was introduced to it (night-intro.mjs).
//
// Importable: personDir.

import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";

export const personDir = (env, cwd) =>
	env.ODIN_QUEUE_DIR
		? resolve(cwd, env.ODIN_QUEUE_DIR)
		: join(homedir(), ".odin-queue", hostname());
