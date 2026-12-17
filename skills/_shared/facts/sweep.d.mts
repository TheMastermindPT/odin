// Types of sweep.mjs, for src/facts-sweep.ts (allowJs is off).

export type Skipped = false | "conditional" | "unconditional";

export type Placement =
	| { readonly found: false }
	| {
			readonly found: true;
			readonly lines: readonly [number, number];
			readonly skipped: Skipped;
	  };

export type Differs =
	| "range"
	| "skip state"
	| "range and skip state"
	| "missing in scanner"
	| "missing in ast";

export type SweepVenv = {
	readonly venv: string | null;
	readonly status: "ok" | "unavailable" | "broken";
	readonly python: string | null;
	readonly why: string | null;
	readonly calls: number;
	readonly files: number;
	readonly tests: number;
	readonly compared: number;
	readonly agreed: number;
};

export type SweepSummary = {
	readonly files: number;
	readonly tests: number;
	readonly compared: number;
	readonly agreed: number;
	readonly disagreed: number;
	readonly unsure: number;
	readonly broken_files: number;
	readonly broken_tests: number;
	readonly unavailable_files: number;
	readonly unavailable_tests: number;
	readonly unreadable: number;
	readonly venvs: readonly SweepVenv[];
};

export type Disagreement = {
	readonly path: string;
	readonly test: string;
	readonly differs: Differs;
	readonly scanner: Placement;
	readonly ast: Placement;
};

/** An answer that is not a comparison: `test` is null for a whole file. */
export type Reason = {
	readonly path: string;
	readonly test: string | null;
	readonly why: string;
};

/** A file whose facts are broken whole: `tests` of its tests could not be compared. */
export type BrokenFile = {
	readonly path: string;
	readonly tests: number;
	readonly why: string;
};

export type Sweep = {
	readonly summary: SweepSummary;
	readonly disagreements: readonly Disagreement[];
	readonly unsure: readonly Reason[];
	readonly broken: readonly BrokenFile[];
	readonly unreadable: readonly {
		readonly path: string;
		readonly why: string;
	}[];
	readonly notes: readonly string[];
	readonly lines: readonly Record<string, unknown>[];
};

export declare const sweepFacts: (options: {
	readonly top: string;
	readonly folder?: string;
}) => Sweep;
