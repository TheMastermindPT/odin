// Types of reprove-red.mjs's runReproveRed, for src/ and the TypeScript tests
// (allowJs is off).

/** A named test's bucket, read mechanically from the runner's report (JUnit, or
    Playwright's JSON). */
export type Bucket =
	| "failed"
	| "failed-import"
	| "passed"
	| "skipped"
	| "mixed"
	| "failed-to-load"
	| "not-found"
	| "unavailable"
	/** Red in some runs of a `--repeat` only, or inconsistent across them. */
	| "flaky";

export type NamedTest = {
	readonly id: string;
	readonly bucket: Bucket;
	/** The failure's first line (a `.py` load failure's last pytest `E` line); under
	    `--repeat`, the runs' buckets when they differ. */
	readonly reason?: string;
	/** Under `--repeat` above 1: the bucket of each run, in order. */
	readonly runs?: readonly Bucket[];
};

/** One run of a `--repeat` above 1. */
export type Repeat = {
	/** 1 for the first run. */
	readonly repeat: number;
	readonly outcome:
		| "red"
		| "red (import)"
		| "failed-to-load"
		| "green"
		| "no-tests"
		| "broken";
	readonly broken?: string;
	readonly exit: number;
	readonly log: string;
	/** As the result's `report`: the path, `missing` or `broken: <why>`. */
	readonly report?: string;
	readonly durationMs: number;
};

/** One unit's verdict under `--shadow two-sided`, today's or the two-sided one. */
export type ShadowVerdict = "red" | "broken" | "passes-on-base" | "unknown";

/** One run's `--shadow two-sided` judgement, beside today's (reprove-shadow.mjs). */
export type Shadow = {
	readonly verdict: ShadowVerdict;
	readonly broken?: string;
	/** Why an `unknown` shadow is unknown, when it ran nothing. */
	readonly reason?: string;
	/** Where the shadow was turned on: the `--shadow` flag or `.odin/config.json`. */
	readonly source: "flag" | "config";
	readonly commitExit?: number;
	readonly commitLog?: string;
	readonly units: readonly {
		readonly unit: string;
		readonly today: ShadowVerdict;
		readonly twoSided: ShadowVerdict;
		/** Why a `broken` unit is broken when the commit side did something else. */
		readonly why?: string;
	}[];
};

/** A call as parsed: the options before `--` and the command after it. */
export type ReproveCall = {
	readonly commit: string;
	readonly base?: string;
	readonly tests: readonly { readonly id: string }[];
	readonly links: readonly string[];
	/** The `--support` values, `\` read as `/`, as given (from the run folder or the top
	    folder). */
	readonly supports: readonly string[];
	/** The `--env` values as given, `<NAME>=<value>`. */
	readonly env: readonly string[];
	readonly timeout: number;
	readonly in?: string;
	/** `--repeat <n>`, absent when not given (one run). */
	readonly repeat?: number;
	/** `--expect red|green`, absent when not given (a red re-proof). */
	readonly expect?: "red" | "green";
	/** `--language python|other`, absent when not given (the named or changed tests pick). */
	readonly language?: "python" | "other";
	/** `--shadow two-sided`, absent when not given. */
	readonly shadow?: "two-sided";
	readonly command: readonly string[];
};

type Ran = {
	/** The command as run, `{tests}` and `{report}` filled in. */
	readonly runner: readonly string[];
	/** The runner's exit code. */
	readonly exit: number;
	readonly log: string;
};

export type ReproveResult = {
	/** The call as given. */
	readonly args: readonly string[];
	readonly call: ReproveCall;
	readonly commit: string;
	readonly base: string;
	/** The language the run is for; the slice's tests in the other one were not run. */
	readonly language: "python" | "other";
	/** The copy plan's lines: `test:`, `fixture:`, `removed:`, `support:` and
	    `diagnostic:`. */
	readonly header: readonly string[];
	/** The support files `--support` overlays, from the top folder, sorted (odin#6). */
	readonly supportOverlaid: readonly string[];
	/** The report's path, `missing` or `broken: <why>`; absent when no test is named. */
	readonly report?: string;
	readonly tests: readonly NamedTest[];
	/** `load-error:` lines. */
	readonly loadErrors: readonly string[];
	/** `diagnostic:` lines about the run. */
	readonly diagnostics: readonly string[];
	/** True when a Python child process's import record is incomplete (odin#22), in any
	    run of a `--repeat`: an otherwise acceptable verdict is then uncertain. */
	readonly childRecordsIncomplete: boolean;
	/** The tests this red rests on that the slice left unchanged since its base, in any run
	    of a `--repeat` (reprove-unchanged.mjs): an otherwise acceptable verdict is then
	    uncertain, unless the slice's contract names them. */
	readonly unchangedRed: readonly string[];
	/** Under `--repeat` above 1: the runs that ran (none for a slice with no test). */
	readonly repeats?: readonly Repeat[];
	/** Under `--repeat` above 1: the time every run took, in milliseconds. */
	readonly durationMs?: number;
	/** Under `--shadow two-sided` only: each run's two-sided shadow (reprove-shadow.mjs). */
	readonly shadow?: readonly Shadow[];
} & (
	| Ran
	| {
			readonly runner?: undefined;
			readonly exit?: undefined;
			readonly log?: undefined;
	  }
) &
	(
		| {
				readonly outcome:
					| "red"
					| "red (import)"
					| "failed-to-load"
					| "green"
					| "no-tests"
					| "flaky";
		  }
		| { readonly outcome: "broken"; readonly broken: string }
	);

/** A call the argument parser rejects. */
export declare class ReproveUsageError extends Error {}

/** The re-proof of one call as data; throws for a broken call. */
export declare const runReproveRed: (options: {
	readonly args: readonly string[];
	readonly cwd: string;
}) => ReproveResult;

/** The CLI's stdout for a result. */
export declare const formatReproveRed: (result: ReproveResult) => string;
