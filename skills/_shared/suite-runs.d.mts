// Types of suite-runs.mjs, for src/ and the tests (allowJs is off).

/** One finished `odin queue` run, as one line of the suite run record. */
export type SuiteRun = {
	readonly schema: 1;
	readonly command: readonly string[];
	/** The folder it ran in, and its work tree's top folder (real paths, `/`). */
	readonly cwd: string;
	readonly worktree: string;
	/** HEAD when it started and when it ended; null on a branch with no commit. */
	readonly commit: string | null;
	readonly commit_at_end: string | null;
	/** True when a tracked file had uncommitted changes at the start or the end. */
	readonly dirty: boolean;
	/** True when the command was the configured full suite, run from the top folder. */
	readonly suite: boolean;
	readonly started: string;
	readonly ended: string;
	readonly exit: number;
};

/** The git state of a folder: null when it is in no work tree. */
export type GitState = {
	readonly worktree: string;
	readonly commonDir: string;
	readonly commit: string | null;
	readonly dirty: boolean;
} | null;

/** The good lines, and each line that cannot be read (none: the record is whole). */
export type SuiteRead = {
	readonly runs: readonly SuiteRun[];
	readonly broken: readonly string[];
};

export type SuiteJudgement = {
	readonly state: "proven" | "owed";
	readonly why: string;
	/** The run that decides, or null when none does. */
	readonly run: SuiteRun | null;
};

export type SuiteProof =
	| (SuiteJudgement & {
			readonly commit: string;
			/** The configured suite command, or null when none is configured. */
			readonly command: readonly string[] | null;
			/** The command to run when owed, else null. */
			readonly next: string | null;
			readonly file: string;
	  })
	| {
			readonly state: "broken";
			readonly why: string;
			readonly problems: readonly string[];
	  };

export declare const SUITE_RUNS_SCHEMA: 1;
export declare const suiteRunsFile: (commonDir: string) => string;
export declare const gitStateAt: (cwd: string) => GitState;
export declare const isSuiteCommand: (
	command: readonly string[],
	suite: readonly string[] | null,
) => boolean;
export declare const readSuiteRuns: (file: string) => SuiteRead;
export declare const judgeSuite: (input: {
	readonly runs: readonly SuiteRun[];
	readonly commit: string;
	readonly command: readonly string[] | null;
}) => SuiteJudgement;
export declare const suiteNext: (command: readonly string[] | null) => string;
export declare const suiteProofAt: (
	cwd: string,
	options?: { readonly commit?: string },
) => SuiteProof;
