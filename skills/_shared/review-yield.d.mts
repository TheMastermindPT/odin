// Types of review-yield.mjs's reader, for src/ (allowJs is off).

export type Bucket = "acted" | "not-acted" | "deferred" | "pending" | "unknown";
export type BucketCounts = { readonly [bucket in Bucket]: number } & {
	readonly unique_catches?: number;
};

export type ReviewFinding = {
	readonly sources: readonly string[];
	readonly bucket: Bucket;
	readonly triage: "patch" | "mechanism" | null;
	readonly uniqueCatch?: true;
};

export declare const yieldOf: (counts: BucketCounts) => string;
export declare const classifyResolution: (cell: unknown) => Bucket;
export declare const countBySource: (
	findings: readonly ReviewFinding[],
) => [string, BucketCounts][];
export type StoreFindingsOptions = {
	readonly index?: readonly string[];
};

export declare const storeFindings: (
	text: string,
	options?: StoreFindingsOptions,
) => ReviewFinding[];
export type ReadReviewsOptions = {
	readonly tolerateUnreadableRoots?: boolean;
};

export declare const readReviews: (
	roots: readonly string[],
	options?: ReadReviewsOptions,
) => {
	readonly files: number;
	readonly unreadable: string[];
	readonly findings: ReviewFinding[];
};
