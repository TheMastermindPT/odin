// run-load.ts: what keeps the computer usable while `odin run` works (run.ts, run-host.ts).
// Two kinds of work, two limits, with 2 cores always left to the developer:
//   a focused test (a session's own, and odin's preflight and red proof): at most 4
//              workers, the cores less 2 shared by the features that `run.max_features`
//              allows (run-limit.ts). The setting, not the runs that go on now: a
//              session's environment is fixed when it starts. Several may run at once.
//   a heavy run that a session starts through `odin queue` (queue-command.ts), such as
//              the full suite: the cores less 2, and 2 less for each other feature at work
//              in the repository, never below 2, since the queue lets one run at a time.
//              Stryker and mutmut get it as their option, pytest and Vitest by the same
//              variables, where the session's smaller share would else hold for them:
//              ODIN_RUN_WORKERS names the variables that loadEnv set, and only those.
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
// Importable: loadEnv, withEnv, focusedWorkers, heavyWorkers, withWorkers, heavyCommand,
// heavyEnv.

import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { othersAt } from "./run-limit.ts";
import { readGit, readRepo } from "./status-git.ts";

/** The cores that the developer keeps. */
const KEPT = 2;

/** Workers for a focused test, when `features` may run at once on `cores`. */
export const focusedWorkers = (cores: number, features: number): number =>
	Math.min(4, Math.max(1, Math.floor((cores - KEPT) / features)));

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

const PYTEST = "PYTEST_XDIST_AUTO_NUM_WORKERS";
const VITEST = "VITEST_MAX_WORKERS";
/** Names the variables that hold a share of odin's, not a choice of the developer's. */
const SHARED = "ODIN_RUN_WORKERS";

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
	const names = [
		...(isSet(env, PYTEST) ? [] : [PYTEST]),
		...(!isSet(env, VITEST) && isSilentOnWorkers(root) ? [VITEST] : []),
	];
	if (names.length === 0) return {};
	return {
		[SHARED]: names.join(","),
		...Object.fromEntries(names.map((name) => [name, workers])),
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

/** Where a heavy run starts, on how many cores. */
type Place = { readonly cwd: string; readonly cores?: number };

/** The workers of a heavy run inside a run of odin (ODIN_RUN); null outside a repository,
    or for the developer's own call. */
const heavyShare = (
	env: NodeJS.ProcessEnv,
	{ cwd, cores = availableParallelism() }: Place,
): number | null => {
	if (env.ODIN_RUN !== "1") return null;
	try {
		return heavyWorkers(cores, othersAt(readRepo(cwd)).length);
	} catch {
		return null;
	}
};

/** The command that `odin queue` runs for `command`: a mutation run inside a run of odin
    gets its share of the computer, any other call is as it was. */
export const heavyCommand = (
	command: Argv,
	{ env, ...place }: Place & { readonly env: NodeJS.ProcessEnv },
): Argv => {
	const workers = heavyShare(env, place);
	return workers === null ? command : withWorkers(command, workers);
};

/** The environment `odin queue` gives its command: `env`, with the share of a heavy run
    in the variables where a session of odin's has that of a focused test. */
export const heavyEnv = (
	env: NodeJS.ProcessEnv,
	place: Place,
): NodeJS.ProcessEnv => {
	const names = (env[SHARED] ?? "")
		.split(",")
		.filter((name) => name === PYTEST || name === VITEST);
	const workers = names.length === 0 ? null : heavyShare(env, place);
	if (workers === null) return env;
	const share = names.map((name) => [name, String(workers)]);
	return { ...env, ...Object.fromEntries(share) };
};
