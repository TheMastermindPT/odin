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

/** What a `mixed` test shows at the base (reprove-cases.mjs splitOf): its failed cases of
    `total`, which count as its red unless `why` says why not; `unsure` failed too and may
    be another test's; `skipped` are ids. */
export type Split = {
	readonly red: readonly { readonly id: string; readonly reason?: string }[];
	readonly unsure: Split["red"];
	readonly skipped: readonly string[];
	readonly total: number;
	readonly why: string | null;
};

export type NamedTest = {
	readonly id: string;
	readonly bucket: Bucket;
	/** The failure's first line (a `.py` load failure's last pytest `E` line); under
	    `--repeat`, the runs' buckets when they differ. */
	readonly reason?: string;
	/** Of a `mixed` test at the base only. */
	readonly split?: Split;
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
	/** What the developer must know of each one inside `src` (src-support.mjs). */
	readonly supportNotes: readonly string[];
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
	/** The Vitest config the call did not name and its runs took (reprove-vitest.mjs). */
	readonly vitestConfig?: string;
	/** Under `--repeat` above 1: the runs that ran (none for a slice with no test). */
	readonly repeats?: readonly Repeat[];
	/** Under `--repeat` above 1: the time every run took, in milliseconds. */
	readonly durationMs?: number;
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

/** A call the helper rejects; `detail` lines say what to do instead. */
export declare class ReproveUsageError extends Error {
	readonly detail: readonly string[];
}

type ReproveOptions = {
	readonly args: readonly string[];
	readonly cwd: string;
};

/** The re-proof of one call as data; throws for a broken call. */
export declare const runReproveRed: (options: ReproveOptions) => ReproveResult;

/** The run of a red re-proof's tests on the commit itself. */
export type GreenRun = Pick<
	ReproveResult,
	"tests" | "loadErrors" | "childRecordsIncomplete" | "report" | "outcome"
> & {
	/** Why, when the outcome is `broken`. */
	readonly broken?: string;
	readonly exit: number;
	readonly log: string;
	/** The first failure's line ("" for none) of each named test only some cases of which
	    fail, else of every failed test of the report. */
	readonly failing: ReadonlyMap<string, string>;
	/** The ids of each named test's cases that passed, in every run of a `--repeat`. */
	readonly passed: ReadonlyMap<string, ReadonlySet<string>>;
	/** The ids of each named test's cases that were skipped, in any run. */
	readonly skipped: ReadonlyMap<string, ReadonlySet<string>>;
	/** A failed result that may be a case of the named test and is not read as one. */
	readonly strays: ReadonlyMap<string, string>;
	/** Of a run that names no test: each test file of the slice, with why its report does
	    not show it passing, or null. */
	readonly files: ReadonlyMap<string, string | null>;
	/** Why a report could not be read, or null. */
	readonly unread: string | null;
};

/** The files a contract names as test support, or none and why. */
export type ContractSupport = {
	readonly lines: readonly string[];
	readonly problem?: string;
};

/** The answer for a call that knows no slice. */
export declare const NO_SLICE: ContractSupport;

/** One call read once: its run at the base, and its run on the commit. A broken call
    throws here; a run that cannot be made throws in its own call. */
export declare const openReprove: (
	options: ReproveOptions & {
		/** What the approved contract of the slice at a commit names as test support. */
		readonly contractSupport?: (commit: string) => ContractSupport;
		/** The words the caller was given, when `args` are not those. */
		readonly typed?: readonly string[];
		/** The workers of a Playwright run for which nobody chose them, and the line that
		    says so; null or absent for Playwright's own number. */
		readonly browserLimit?: {
			readonly workers: number;
			readonly said: string;
		} | null;
	},
) => {
	readonly red: () => ReproveResult;
	readonly green: () => GreenRun;
};

/** The CLI's stdout for a result. */
export declare const formatReproveRed: (result: ReproveResult) => string;
