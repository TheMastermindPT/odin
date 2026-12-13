// Types of commit-marks.mjs, for src/ (allowJs is off).

export type RangeCommit = {
	readonly sha: string;
	readonly short: string;
	readonly message: string;
	readonly reviews: readonly string[];
};

export declare const LABELS: readonly string[];
export declare function git(
	cwd: string,
	args: readonly string[],
): {
	readonly status: number | null;
	readonly out: string;
	readonly err: string;
};
export declare function commitsIn(
	cwd: string,
	base: string,
	head?: string,
	options?: readonly string[],
): RangeCommit[];
export declare function commitsSince(
	cwd: string,
	base: string,
	head?: string,
): RangeCommit[];
export declare function reviewOf(commit: {
	readonly short: string;
	readonly reviews: readonly string[];
}): string | null;
export declare function evidenceOf(message: string): string[];
