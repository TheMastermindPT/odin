// run-share.ts: the variables that carry the test workers `odin run` gives one test run
// (run-load.ts sets them), read back from an environment.
//
// Importable: PYTEST, VITEST, SHARED, sharesIn.

export const PYTEST = "PYTEST_XDIST_AUTO_NUM_WORKERS";
export const VITEST = "VITEST_MAX_WORKERS";
/** Lists the shares that odin set, as `NAME=4,OTHER=4`: not a choice of the developer's. */
export const SHARED = "ODIN_RUN_WORKERS";

/** The variables that still hold the share that odin gave, with that share: a value that
    somebody changed since is a choice, and is left alone. */
export const sharesIn = (env: NodeJS.ProcessEnv): ReadonlyMap<string, number> =>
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
