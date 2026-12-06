// Types of lane.mjs's classifier, thresholds and graph hubs, for src/ (allowJs is off).

export type LaneFile = {
	readonly path: string;
	readonly added?: number;
	readonly deleted?: number;
};

export type LaneThresholds = {
	readonly fast: {
		readonly maxSlices: number;
		readonly maxLines: number;
		readonly maxFiles: number;
	};
	readonly broken?: string;
	readonly configFile?: string;
};

export declare const classifyLane: (
	input: {
		readonly files: readonly LaneFile[];
		readonly slices?: number;
		readonly hubs?: readonly string[];
	},
	thresholds?: LaneThresholds,
) => {
	readonly lane: "fast" | "normal";
	readonly reasons: readonly string[];
	readonly diagnostics: readonly string[];
};
export declare const loadLaneThresholds: (repoRoot: string) => LaneThresholds;
export declare const readHubs: (
	graphPath: string,
	paths: readonly string[],
) => { readonly hubs: readonly string[] } | { readonly broken: string };
export declare const isLaneExcluded: (path: string) => boolean;
export declare const renamedRangeFiles: (
	root: string,
	range: string,
) => LaneFile[];

/** True for bytes git would call binary: a NUL in the first 8000. */
export declare const looksBinary: (bytes: Uint8Array) => boolean;
