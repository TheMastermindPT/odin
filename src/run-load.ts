// run-load.ts: what keeps the computer usable while `odin run` works (run.ts, run-host.ts).
// Two kinds of work, two limits, with 2 cores always left to the developer:
//   a focused test (a session's own, and odin's preflight and red proof): at most 4
//              workers, the cores less 2 shared by the features that `run.max_features`
//              allows (run-limit.ts). The setting, not the runs that go on now: a
//              session's environment is fixed when it starts. Several may run at once.
//   a heavy run that a session starts through `odin queue` (queue-command.ts), such as
//              the full suite: the cores less 2 and less a focused test of each other
//              feature at work in the repository, shared by the slots of the queue, never
//              below 2, counted when its turn comes. Stryker and mutmut get it as their
//              option, and one test worker in each of theirs. Vitest and pytest get it in
//              the variables below, but only when the command, or the package.json script
//              it starts, is one run of theirs and nothing else (ONE_RUN); a line that odin
//              cannot tell may start several, and gets 2 for each. ODIN_RUN_WORKERS lists
//              the values that odin set: only those are changed. A run that starts although
//              the computer has too little room (queue-load.ts) gets 2. The developer's own
//              `odin queue`, outside a run of odin, is always left as it is.
// And all of it runs below normal priority, which every program started takes over, on
// Windows and on Linux (run-priority.ts).
//
// Measured (Vitest 1 to 4, pytest-xdist 3.8), and the reason for what is not set:
//   PYTEST_XDIST_AUTO_NUM_WORKERS  read for `-n auto` and `-n logical` only; `-n 1` and a
//              project without xdist do not change. Always set.
//   VITEST_MAX_WORKERS  read by Vitest 4, where it beats everything else, also
//              `fileParallelism: false` and `--maxWorkers=1`: tests that must run one
//              after the other would run together. So it is left out where a Vitest or
//              Vite config, or a package.json (its scripts), sets how files run, and
//              `odin queue` takes it out where its command does; a document that speaks
//              of workers changes nothing. Not seen: a setting in a file whose name says
//              nothing of Vitest or config.
//   VITEST_MAX_THREADS, VITEST_MAX_FORKS  (Vitest 1 to 3) stop the run with an error when
//              they are below the project's minimum, with Vitest 1 and 2 also by default.
//              Never set: there only the priority helps.
// A variable that the developer set, an option that is given, and a `concurrency` in
// Stryker's config, which the option would beat, are left as they are.
//
// Importable: loadEnv, withEnv, focusedWorkers, heavyWorkers, withWorkers, heavyCall,
// FEW_WORKERS.

import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve, win32 } from "node:path";
import { maxFeatures, othersAt } from "./run-limit.ts";
import { type Repo, readGit, readRepo } from "./status-git.ts";

/** The cores that the developer keeps. */
const KEPT = 2;

/** Workers for a focused test, when `features` may run at once on `cores`. */
export const focusedWorkers = (cores: number, features: number): number =>
	Math.min(4, Math.max(1, Math.floor((cores - KEPT) / features)));

/** Workers for each of `slots` heavy runs while `others` features are at work beside them,
    `each` with a focused test. */
export const heavyWorkers = (
	cores: number,
	{
		others,
		each,
		slots = 1,
	}: {
		readonly others: number;
		readonly each: number;
		readonly slots?: number;
	},
): number => {
	const free = Math.max(1, cores - KEPT);
	const left = Math.floor((free - each * others) / slots);
	return Math.min(free, Math.max(2, left));
};

/** Workers for each test run of a queued command that odin cannot tell, and at most for
    one that starts on a computer with too little room (queue-load.ts). */
export const FEW_WORKERS = 2;

/** Words of a config that sets how Vitest runs its files. Benchmarks count too: Vitest
    runs those one by one unless the variable is set. */
const SETS_WORKERS =
	"(max|min)[-_]?(workers|threads|forks)|file-?parallelism|single-?(thread|fork)|pool-?options|vitest bench|benchmark";

/** The files that can set it: a Vitest or Vite config or workspace, a file it shares its
    settings from (as far as the name tells), a package.json. */
const CONFIGS = [
	":(glob,icase)**/*vitest*",
	":(glob,icase)**/vite.*",
	":(glob,icase)**/*.config.*",
	":(glob)**/package.json",
	":(exclude,glob,icase)**/jest.config.*",
	":(exclude,glob,icase)**/playwright.config.*",
	":(exclude,glob,icase)**/stryker.config.*",
	":(exclude,glob,icase)**/wdio.config.*",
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
/** Lists the shares that odin set, as `NAME=4,OTHER=4`: not a choice of the developer's. */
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
		[SHARED]: names.map((name) => `${name}=${workers}`).join(","),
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

/** The tool that `word` starts: its name with no folder (either slash) and no launcher's
    extension. A script of the same name is none: it may do anything. */
const toolOf = (word: string): string =>
	win32
		.basename(word)
		.toLowerCase()
		.replace(/\.(cmd|exe|ps1|bat)$/, "");

const isGiven = (rest: readonly string[], given: readonly string[]): boolean =>
	rest.some((word) =>
		given.some((form) => word === form || word.startsWith(`${form}=`)),
	);

/** A command: its program, then its arguments. */
type Argv = readonly [string, ...string[]];

/** Where Stryker or mutmut stands in `command`, right before its `run`; -1 without one. */
const toolAt = (command: Argv): number =>
	command.findIndex(
		(word, index) =>
			Object.hasOwn(TOOLS, toolOf(word)) && command[index + 1] === "run",
	);

const CONCURRENCY = /concurrency/i;
/** The names under which Stryker looks for its config by itself. */
const STRYKER_CONFIGS = [
	...["", "."].flatMap((dot) =>
		["conf", "config"].flatMap((kind) =>
			["json", "js", "mjs", "cjs"].map(
				(type) => `:(glob)**/${dot}stryker.${kind}.${type}`,
			),
		),
	),
	":(exclude,glob)**/node_modules/**",
];

/** Whether the file `path` speaks of a concurrency; false when there is none. */
const namesConcurrency = (path: string): boolean => {
	try {
		return CONCURRENCY.test(readFileSync(path, "utf-8"));
	} catch {
		return false;
	}
};

/** Whether a config of Stryker says its concurrency for `command` in `cwd`: one in the
    worktree at `root`, or one that the command names. True when git cannot say. */
const hasOwnConcurrency = (
	command: Argv,
	cwd: string,
	root: string,
): boolean => {
	const at = toolAt(command);
	if (at === -1 || toolOf(command[at] ?? "") !== "stryker") return false;
	const args = ["grep", "-q", "-i", "-I", "--untracked", "-e"];
	const { status } = readGit(root, [
		...args,
		CONCURRENCY.source,
		"--",
		...STRYKER_CONFIGS,
	]);
	const named = command.slice(at + 2).map((word) => resolve(cwd, word));
	return status !== 1 || named.some(namesConcurrency);
};

/** `command` with Stryker's or mutmut's worker option set to `workers` after its `run`,
    unless it is given; any other command as it is. */
export const withWorkers = (command: Argv, workers: number): Argv => {
	const at = toolAt(command);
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

/** The line that `command` runs: its words, or the script of the package.json in `cwd`
    that npm, pnpm, yarn or bun starts by them. */
const lineOf = ([bin, ...args]: Argv, cwd: string): string => {
	const words = [toolOf(bin), ...args].join(" ");
	if (!/^(npm|pnpm|yarn|bun) /.test(words)) return words;
	const [name = "", ...rest] = args[0] === "run" ? args.slice(1) : args;
	try {
		const { scripts } = JSON.parse(
			readFileSync(join(cwd, "package.json"), "utf-8"),
		);
		return typeof scripts?.[name] === "string"
			? [scripts[name], ...rest].join(" ")
			: words;
	} catch {
		return words;
	}
};

/** A line that is one run of Vitest or pytest and nothing else: only launchers before it,
    and no shell sign that starts a second program. Other lines may start several. */
const ONE_RUN =
	/^((npx|bunx|npm|pnpm|yarn|bun|exec|dlx|run|uv|poetry|pdm|hatch|python[\d.]*|py|node|-m) )*(\S*[\\/])?(vitest(\.mjs|\.cmd|\.exe)?|pytest(\.exe)?)( [^&|;\n]*)?$/i;
const MUTATES = /\b(stryker|mutmut)\b/i;
const FIXES_WORKERS = new RegExp(`${SETS_WORKERS}|\\bbench\\b`, "i");

/** The variables that still hold the share that odin gave, with that share: a value that
    somebody changed since is a choice, and is left alone. */
const sharesIn = (env: NodeJS.ProcessEnv): ReadonlyMap<string, number> =>
	new Map(
		(env[SHARED] ?? "")
			.split(",")
			.map((pair) => pair.split("="))
			.filter(
				([name = "", value]) =>
					(name === PYTEST || name === VITEST) && env[name] === value,
			)
			.map(([name = "", value]) => [name, Number(value)]),
	);

/** The workers of the test runs in `line`, where Vitest or pytest had `share`: null for
    none of odin's. `heavy` is null where the line may not have the share of a heavy run. */
const workersFor = (
	name: string,
	share: number,
	{
		line,
		root,
		heavy,
	}: {
		readonly line: string;
		readonly root: string;
		readonly heavy: number | null;
	},
): number | null => {
	// Stryker and mutmut have workers of their own: one test worker in each. Stryker asks
	// Vitest for that by an option, which the variable would beat.
	if (MUTATES.test(line)) return name === VITEST ? null : 1;
	if (name === VITEST && (FIXES_WORKERS.test(line) || !isSilentOnWorkers(root)))
		return null;
	return heavy !== null && ONE_RUN.test(line)
		? heavy
		: Math.min(share, FEW_WORKERS);
};

type Heavy = { readonly command: Argv; readonly env: NodeJS.ProcessEnv };

/** Where a heavy run starts: `isInner` inside another call's turn, whose share it has;
    `isSmall` when the computer still has too little room for it (queue-load.ts). */
type Place = {
	readonly cwd: string;
	readonly slots?: number;
	readonly isInner?: boolean;
	readonly cores?: number;
	readonly isSmall?: boolean;
};

/** The share of a heavy run at `repo`, or why it cannot be told. */
const shareAt = (
	repo: Repo,
	{ slots = 1, cores = availableParallelism(), isSmall }: Place,
): { readonly workers: number } | { readonly problem: string } => {
	try {
		const each = focusedWorkers(cores, maxFeatures(repo));
		const others = othersAt(repo).length;
		const workers = heavyWorkers(cores, { others, each, slots });
		return { workers: isSmall ? Math.min(workers, FEW_WORKERS) : workers };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { problem: `it keeps the small worker limit: ${why}` };
	}
};

const repoAt = (cwd: string): Repo | null => {
	try {
		return readRepo(cwd);
	} catch {
		return null;
	}
};

/** `env` with each share that odin set changed to what the queued command gets. */
const withShares = (
	env: NodeJS.ProcessEnv,
	at: Parameters<typeof workersFor>[2],
): NodeJS.ProcessEnv => {
	const next = { ...env };
	const left: string[] = [];
	for (const [name, had] of sharesIn(env)) {
		const now = workersFor(name, had, at);
		if (now === null) delete next[name];
		else {
			next[name] = String(now);
			left.push(`${name}=${now}`);
		}
	}
	// A queue inside this command may still take them away.
	if (left.length > 0) next[SHARED] = left.join(",");
	else delete next[SHARED];
	return next;
};

/** What `odin queue` starts for `command` when its turn comes. Inside a run of odin
    (ODIN_RUN) a mutation run, or one run of Vitest or pytest, gets the share of a heavy
    run, or the small one (`isSmall`); outside a repository, or for the developer's own
    call, all is as it was. `problem`: why the share could not be counted. */
export const heavyCall = (
	{ command, env }: Heavy,
	place: Place,
): Heavy & { readonly problem?: string } => {
	const repo = env.ODIN_RUN === "1" ? repoAt(place.cwd) : null;
	if (repo === null) return { command, env };
	const { root } = repo;
	const share = shareAt(repo, place);
	const workers = "workers" in share ? share.workers : null;
	const line = lineOf(command, place.cwd);
	const heavy = place.isInner ? null : workers;
	const isKept =
		workers === null || hasOwnConcurrency(command, place.cwd, root);
	return {
		command: isKept ? command : withWorkers(command, workers),
		env: withShares(env, { line, root, heavy }),
		...("problem" in share ? { problem: share.problem } : {}),
	};
};
