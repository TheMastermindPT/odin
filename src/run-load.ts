// run-load.ts: what keeps the computer usable while `odin run` works (run.ts, run-host.ts).
// Two kinds of work, two limits, with 2 cores always left to the developer:
//   a focused test (a session's own, and odin's preflight and red proof): at most 2
//              workers, the cores less 2 shared by the features that `run.max_features`
//              allows (run-limit.ts). The setting, not the runs that go on now: a
//              session's environment is fixed when it starts.
//   a heavy run that a session starts through `odin queue` (queue-command.ts): Stryker
//              and mutmut get the cores less 2, and 2 less for each other feature at work
//              in the repository, never below 2.
// And all of it runs below normal priority, which every program started takes over, on
// Windows and on Linux (run-priority.ts).
//
// Measured (Vitest 1 to 4, pytest-xdist 3.8), and the reason for what is not set:
//   PYTEST_XDIST_AUTO_NUM_WORKERS  read for `-n auto` and `-n logical` only; `-n 1` and a
//              project without xdist do not change. Always set.
//   VITEST_MAX_WORKERS  read by Vitest 4, where it beats everything else, also
//              `fileParallelism: false` and `--maxWorkers=1`: tests that must run one
//              after the other would run together. So it is left out where a Vitest or
//              Vite config, or a package.json (its scripts), sets how files run; a
//              document that speaks of workers changes nothing.
//   VITEST_MAX_THREADS, VITEST_MAX_FORKS  (Vitest 1 to 3) stop the run with an error when
//              they are below the project's minimum, with Vitest 1 and 2 also by default.
//              Never set: there only the priority helps.
// A variable that is set already, and an option that is given, are left as they are.
//
// Importable: loadEnv, withEnv, focusedWorkers, heavyWorkers, withWorkers, heavyCommand.

import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { othersAt } from "./run-limit.ts";
import { readGit, readRepo } from "./status-git.ts";

/** The cores that the developer keeps. */
const KEPT = 2;

/** Workers for a focused test, when `features` may run at once on `cores`. */
export const focusedWorkers = (cores: number, features: number): number =>
	Math.min(2, Math.max(1, Math.floor((cores - KEPT) / features)));

/** Workers for a heavy run while `others` features are at work beside it. */
export const heavyWorkers = (cores: number, others: number): number => {
	const free = Math.max(1, cores - KEPT);
	return others === 0 ? free : Math.min(free, Math.max(2, free - 2 * others));
};

/** Words of a config that sets how Vitest runs its files. Benchmarks count too: Vitest
    runs those one by one unless the variable is set. */
const SETS_WORKERS =
	"(max|min)[-_]?(workers|threads|forks)|file-?parallelism|single-?(thread|fork)|pool-?options|vitest bench|benchmark";

/** The files that can set it: a Vitest or Vite config, a workspace, a package.json. */
const CONFIGS = [
	":(glob,icase)**/vitest.config.*",
	":(glob,icase)**/vitest.workspace.*",
	":(glob,icase)**/vite.config.*",
	":(glob)**/package.json",
	":(exclude,glob)**/node_modules/**",
];

/** Whether no config of the worktree at `root` sets Vitest's workers; false when git
    cannot say. */
const isSilentOnWorkers = (root: string): boolean => {
	const args = ["grep", "-q", "-i", "-I", "-E", "--untracked"];
	const { status } = readGit(root, [
		...args,
		"-e",
		SETS_WORKERS,
		"--",
		...CONFIGS,
	]);
	return status === 1;
};

const isSet = (env: NodeJS.ProcessEnv, name: string): boolean =>
	Object.keys(env).some((key) => key.toUpperCase() === name);

/** The variables to add to `env` for focused tests in the worktree at `root`, when
    `features` may run at once. */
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
	const workers = String(focusedWorkers(cores, features));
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

/** Runs `work` with `vars` in this process's environment, as the programs it starts see
    it, and takes them out again after. */
export const withEnv = <T>(
	vars: { readonly [name: string]: string },
	work: () => T,
): T => {
	const added = Object.keys(vars).filter((name) => !isSet(process.env, name));
	for (const name of added) process.env[name] = vars[name];
	try {
		return work();
	} finally {
		for (const name of added) delete process.env[name];
	}
};

/** A tool's own option for its workers, and the forms in which it may be given. */
const TOOLS: {
	readonly [tool: string]: {
		readonly option: string;
		readonly given: readonly string[];
	};
} = {
	stryker: { option: "--concurrency", given: ["--concurrency", "-c"] },
	mutmut: { option: "--max-children", given: ["--max-children"] },
};

/** The tool that `word` starts: its name with no folder, and on Windows its launcher's
    extension. A script of the same name is none: it may do anything. */
const toolOf = (word: string): string =>
	basename(word)
		.toLowerCase()
		.replace(/\.(cmd|exe|ps1|bat)$/, "");

const isGiven = (rest: readonly string[], given: readonly string[]): boolean =>
	rest.some((word) =>
		given.some((form) => word === form || word.startsWith(`${form}=`)),
	);

/** A command: its program, then its arguments. */
type Argv = readonly [string, ...string[]];

/** `command` with Stryker's or mutmut's worker option set to `workers` after its `run`,
    unless it is given; any other command as it is. */
export const withWorkers = (command: Argv, workers: number): Argv => {
	const at = command.findIndex(
		(word, index) =>
			Object.hasOwn(TOOLS, toolOf(word)) && command[index + 1] === "run",
	);
	if (at === -1) return command;
	const { option, given } = TOOLS[toolOf(command[at] ?? "")] ?? TOOLS.stryker;
	const rest = command.slice(at + 2);
	if (isGiven(rest, given)) return command;
	return [
		command[0],
		...command.slice(1, at + 2),
		option,
		String(workers),
		...rest,
	];
};

/** The command that `odin queue` runs for `command`: inside a run of odin (ODIN_RUN), a
    mutation run gets its share of the computer; outside a repository, or for the
    developer's own call, it is as it was. */
export const heavyCommand = (
	command: Argv,
	{
		env,
		cwd,
		cores = availableParallelism(),
	}: {
		readonly env: NodeJS.ProcessEnv;
		readonly cwd: string;
		readonly cores?: number;
	},
): Argv => {
	if (env.ODIN_RUN !== "1") return command;
	let others: number;
	try {
		others = othersAt(readRepo(cwd)).length;
	} catch {
		return command;
	}
	return withWorkers(command, heavyWorkers(cores, others));
};
