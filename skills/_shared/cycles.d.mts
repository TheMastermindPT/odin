// Types of the cycle-log reading part of cycles.mjs, for src/ (allowJs is off).

import type { CycleRecord } from "./cycle-timing.mjs";

/** Every cycle log file of a repository read together (readAllCycleLogs). */
export type CycleLogs = {
	/** False only when there is no legacy log and no shard. */
	readonly exists: boolean;
	/** Every file's records merged by time, stably; undated records kept. */
	readonly records: CycleRecord[];
	readonly malformed: number;
	/** Each file holding lines that are not a JSON object, with how many. */
	readonly malformedByFile: { readonly [file: string]: number };
	readonly files: readonly string[];
};

/** One worktree's own cycle records (readWorktreeCycles). */
export type WorktreeCycles = {
	readonly records: CycleRecord[];
	readonly malformedByFile: { readonly [file: string]: number };
	readonly files: readonly string[];
};

export declare const readWorktreeCycles: (
	commonDir: string,
	worktree: string,
	branch: string | null,
) => WorktreeCycles;

export declare const DETACHED: string;
export declare const cycleCommonAt: (cwd: string) => string;
export declare const readAllCycleLogs: (commonDir: string) => CycleLogs;
export declare const cycleLogPath: (commonDir: string) => string;
export declare const cycleShardId: (worktree: string) => string;
export declare function readHeadBranch(res: {
	readonly status: number | null;
	readonly out: string;
	readonly err?: string;
}): { readonly branch: string | null } | { readonly problem: string };
