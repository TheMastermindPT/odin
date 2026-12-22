// run-load.ts: what keeps the computer usable while sessions of `odin run` work
// (run-host.ts). Their environment holds a limit on parallel test workers, so it counts
// also when an agent forgets `odin queue`: the cores, less a quarter for the developer,
// shared by the features that may run at once (run-limit.ts). And the sessions run below
// normal priority, which every program they start takes over, on Windows and on Linux
// (run-launch.ts).
//
// Measured (Vitest 1 to 4, pytest-xdist 3.8), and the reason for what is not set:
//   PYTEST_XDIST_AUTO_NUM_WORKERS  read for `-n auto` and `-n logical` only; `-n 1` and a
//              project without xdist do not change. Always set.
//   VITEST_MAX_WORKERS  read by Vitest 4, where it beats everything else, also
//              `fileParallelism: false` and `--maxWorkers=1`: tests that must run one
//              after the other would run together. So it is set only when no file of the
//              worktree speaks of workers; then they run in parallel anyway.
//   VITEST_MAX_THREADS, VITEST_MAX_FORKS  (Vitest 1 to 3) stop the run with an error when
//              they are below the project's minimum, with Vitest 1 and 2 also by default.
//              Never set: there only the priority helps.
// A variable that is set already is left as it is.
//
// Importable: loadEnv, workersFor.

import { availableParallelism } from "node:os";
import { readGit } from "./status-git.ts";

/** Workers for one of `features`, on a computer with `cores`. */
export const workersFor = (cores: number, features: number): number => {
	const free = Math.max(1, Math.ceil(cores / 4));
	return Math.max(1, Math.floor((cores - free) / features));
};

/** Words of a project that says itself how its Vitest files run. Benchmarks count too:
    Vitest runs those one by one unless the variable is set. */
const SPEAKS_OF_WORKERS =
	"(max|min)[-_]?(workers|threads|forks)|file-?parallelism|single-?(thread|fork)|pool-?options|vitest bench|[{, ]bench[ ,}].*vitest";

/** Whether no file of the worktree at `root` speaks of workers; false when git cannot
    say. */
const isSilentOnWorkers = (root: string): boolean => {
	const args = ["grep", "-q", "-i", "-I", "-E", "--untracked"];
	const { status } = readGit(root, [...args, "-e", SPEAKS_OF_WORKERS]);
	return status === 1;
};

const isSet = (env: NodeJS.ProcessEnv, name: string): boolean =>
	Object.keys(env).some((key) => key.toUpperCase() === name);

/** The variables to add to `env` for a session in the worktree at `root`. */
export const loadEnv = (
	env: NodeJS.ProcessEnv,
	{
		root,
		features,
		cores = availableParallelism(),
	}: {
		readonly root: string;
		readonly features: number;
		readonly cores?: number;
	},
): { readonly [name: string]: string } => {
	const workers = String(workersFor(cores, features));
	const isFree = (name: string): boolean => !isSet(env, name);
	return {
		...(isFree("PYTEST_XDIST_AUTO_NUM_WORKERS")
			? { PYTEST_XDIST_AUTO_NUM_WORKERS: workers }
			: {}),
		...(isFree("VITEST_MAX_WORKERS") && isSilentOnWorkers(root)
			? { VITEST_MAX_WORKERS: workers }
			: {}),
	};
};
