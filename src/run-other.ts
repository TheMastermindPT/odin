// run-other.ts: which feature `odin run` takes at night when its own can go no further.
// Only one that `odin run` moved before in its own linked worktree, with nothing at work in
// it now: a feature that the developer never started is theirs to start. Each worktree is
// taken once in a run, so a night never goes round.
//
// Importable: otherWork.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { idleAt } from "./run-decision.ts";
import { mainOf, pathsOf } from "./run-fleet.ts";
import type { Repo } from "./status-git.ts";

type Look = {
	/** The worktrees that this run was in already. */
	readonly done: ReadonlySet<string>;
	readonly env: NodeJS.ProcessEnv;
	/** Tells why a worktree is passed over that cannot be told. */
	readonly say: (line: string) => void;
};

/** The next worktree with work in progress, or null. */
export const otherWork = (
	here: Repo,
	{ done, env, say }: Look,
): string | null => {
	const main = mainOf(here);
	const isWorkIn = (path: string): boolean => {
		try {
			return idleAt(here, path, env) !== null;
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			say(`night: ${path} is passed over: ${why}`);
			return false;
		}
	};
	const paths = pathsOf(here).map(realPosix);
	return (
		paths.find((path) => path !== main && !done.has(path) && isWorkIn(path)) ??
		null
	);
};
