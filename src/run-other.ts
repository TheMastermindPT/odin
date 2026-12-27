// run-other.ts: which feature `odin run` takes at night when its own can go no further.
// Only one that `odin run` moved before in its own linked worktree, with nothing at work in
// it now: a feature that the developer never started, or whose run they may have stopped
// (run-fleet.ts isCutOff), is theirs to start. A worktree where a
// Claude session of theirs is open is left alone, clean or not, and so is one where that
// cannot be told (run-lead.ts whyTaken). Each worktree is taken once in a run, so a night
// never goes round.
//
// Importable: otherWork.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { idleAt } from "./run-decision.ts";
import { isCutOff, logAt, mainOf, pathsOf } from "./run-fleet.ts";
import { sessionsAt } from "./run-host.ts";
import { whyTaken } from "./run-lead.ts";
import type { Repo } from "./status-git.ts";

type Look = {
	/** The worktrees that this run was in already, or left alone. */
	readonly done: Set<string>;
	readonly env: NodeJS.ProcessEnv;
	/** Tells why a worktree with work is left alone. */
	readonly say: (line: string) => void;
};

/** Why the work in progress at `path` is left alone, null when it can go on; undefined
    without any. */
const whyNot = (
	here: Repo,
	path: string,
	env: NodeJS.ProcessEnv,
): string | null | undefined => {
	try {
		if (idleAt(here, path, env) === null) return undefined;
		if (isCutOff(logAt(here, path)))
			return "its own odin run was stopped, so only you start it again";
		return whyTaken(sessionsAt({ cwd: here.root, env }), path);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
};

/** The next worktree with work in progress that nobody is in, or null. Each one that is
    taken or left alone goes on `done`. */
export const otherWork = (
	here: Repo,
	{ done, env, say }: Look,
): string | null => {
	const main = mainOf(here);
	const paths = pathsOf(here).map(realPosix);
	for (const path of paths) {
		if (path === main || done.has(path)) continue;
		done.add(path);
		const why = whyNot(here, path, env);
		if (why === null) return path;
		if (why !== undefined) say(`night: ${path} is left alone: ${why}`);
	}
	return null;
};
