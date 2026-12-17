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

export type Escape = {
	readonly feature: string;
	readonly slice: string;
	readonly reduced: "verifier-skipped" | "fix-packet";
	readonly path: string;
	readonly severity: "critical" | "important";
	readonly source: string;
};

export declare const readEscapes: (roots: readonly string[]) => {
	readonly verifier_skipped: number;
	readonly fix_packets: number;
	readonly fix_packet_ratio: number | null;
	readonly features: readonly {
		readonly feature: string;
		readonly critical: number;
		readonly important: number;
	}[];
	readonly escapes: readonly Escape[];
	readonly unreadable: readonly string[];
};
