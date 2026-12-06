// Types of the structured part of cycle-timing.mjs, for src/ (allowJs is off).

/** One parsed cycle-log line: a JSON object whose fields the hook wrote. */
export type CycleRecord = { readonly [field: string]: unknown };

export declare const stageSpans: (own: readonly CycleRecord[]) => {
	readonly stage: unknown;
	readonly time: string;
	readonly ms: number;
	/** `ms` is negative: the log's clocks disagree, so it is no duration. */
	readonly skewed: boolean;
}[];

export declare const waitTotals: (own: readonly CycleRecord[]) => {
	readonly asks: number;
	readonly timed: number;
	readonly ms: number;
};

export type AgentRun = {
	readonly agent: string;
	readonly ms: number;
	/** When the run started. */
	readonly time: string;
};

export declare const agentRuns: (own: readonly CycleRecord[]) => {
	readonly runs: AgentRun[];
	readonly unfinished: CycleRecord[];
	readonly orphans: CycleRecord[];
	/** Runs that finish before they start (clock skew), never in `runs`. */
	readonly skewed: AgentRun[];
};

export declare const briefSizes: (own: readonly CycleRecord[]) => {
	readonly sizes: Map<string, number[]>;
	readonly missing: number;
};

export declare const valuesByAgent: <T extends CycleRecord | AgentRun>(
	items: readonly T[],
	pick: (item: T) => number,
) => Map<string, number[]>;

export declare const median: (sorted: readonly number[]) => number;
