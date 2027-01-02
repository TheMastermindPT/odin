// Types of slice-preflight.mjs's runPreflight, for src/ and the TypeScript tests
// (allowJs is off).

export type PreflightOptions = {
	readonly artifact: string;
	readonly slice: string;
	readonly base: string;
	readonly candidate: string;
	readonly evidence?: readonly string[];
	readonly cwd: string;
	/** Absolute folder whose installed runners the reprove, reprove-pin and
	    rerun-pin lines use; defaults to the repository root of `cwd`. */
	readonly runnerRoot?: string;
	/** The facts session to read the tests with (facts/session.mjs); default: a new one
	    over the repository. */
	readonly facts?: unknown;
};

/** A test of an earlier approved slice of the feature that this slice altered. */
export type EarlierProof = {
	readonly slice: string;
	/** The file at the base. */
	readonly file: string;
	/** Absent for a whole-file test. */
	readonly test?: string;
	readonly state: "lost" | "touched" | "retired";
	/** Where a renamed file is at the candidate. */
	readonly new_file?: string;
	/** Touched only: the live test a `- Touches ... <old> -> <new>` line renames it to. */
	readonly new_test?: string;
	/** Touched: a `- Touches` line acknowledges it. Retired: always true, an approved
	    contract names it. */
	readonly acknowledged?: boolean;
	/** Touched only: the plain command that runs it green at the candidate. */
	readonly rerun?: string;
};

/** What an accepted slice of any feature takes from the slice under preflight
    (accepted-tests.mjs). A test is `<path>::<title>`. */
type OtherSlice = {
	/** `<feature>/<slice file name>`. */
	readonly slice: string;
	/** The commit it was accepted at. */
	readonly commit: string;
	/** Unchanged since then: not asked for here. */
	readonly tests: readonly string[];
	/** Asked for here, since it cannot be told. */
	readonly unsure: readonly { readonly test: string; readonly why: string }[];
};

export type PreflightResult = {
	readonly outcome: "clean" | "partial" | "findings";
	readonly base: string;
	readonly candidate: string;
	readonly findings: readonly string[];
	readonly unchecked: readonly string[];
	readonly diagnostics: readonly string[];
	/** The red re-proof calls, the tests of one JS/TS file joined (reprove-groups.mjs). */
	readonly reprove: readonly string[];
	/** The refactor pins' `--expect green` re-proof calls (after `odin reprove-red`). */
	readonly reprovePin: readonly string[];
	/** The refactor pins' plain green commands at the candidate. */
	readonly rerunPin: readonly string[];
	/** Both plans with one line per test, each with the ids of the behaviors it proves. */
	readonly calls: readonly {
		readonly kind: "red" | "pin";
		readonly line: string;
		readonly behaviors: readonly string[];
	}[];
	/** The behaviors with a Test line that names several Python tests: their `--test` ids,
	    and what to write on the line. */
	readonly unnamed: readonly {
		readonly behavior: string;
		readonly tests: readonly string[];
		readonly fix: string;
	}[];
	readonly earlierProofs: readonly EarlierProof[];
	/** The tests found by a behavior's ID that another slice was accepted with, by slice. */
	readonly otherSlices: readonly OtherSlice[];
	/** How many behaviors have an own test a later slice renamed or retired. */
	readonly ownSettled: number;
};

export declare const runPreflight: (
	options: PreflightOptions,
) => PreflightResult;
