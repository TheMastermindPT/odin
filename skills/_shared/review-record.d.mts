// Types of review-record.mjs, for src/ (allowJs is off).

type Facts = {
	readonly at: string;
	readonly commit: string;
	readonly packet_sha256: string;
	readonly lines: number;
	readonly last_line_sha256: string;
};

/** A packet built for the candidate review of a contract. */
export type PacketLine = Facts & {
	readonly kind: "packet";
	readonly feature: string;
	readonly slice: string;
	readonly contract: string;
	readonly base: string;
};

export type FixPacketLine = Facts & {
	readonly kind: "fix-packet";
	readonly prior_commit: string;
	readonly full_packet_sha256: string;
};

/** What a reviewer reported, in fixed words and counts. */
export type ReviewLine = {
	readonly at: string;
	readonly kind: "review";
	readonly role: string;
	readonly agent_id: string | null;
	readonly via: string;
	readonly packet_sha256: string | null;
	readonly mode: string | null;
	readonly candidate: string | null;
	readonly read: string;
	readonly result: string;
	readonly doubt: string | null;
	readonly inspection: string;
	readonly blockers: number;
	readonly concerns: number;
	readonly suggestions: number;
	readonly needs_run: number;
	/** The product choices that the contract leaves open and later slices rest on; null or left out when the
	    reviewer did not say. */
	readonly open_choices?: number | null;
	/** Those that no later slice rests on, in the same way. */
	readonly small_choices?: number | null;
};

/** What cannot be read, why, and the latest time (ms) it can be of. */
export type Doubt = { readonly why: string; readonly until: number };

export declare const reviewShard: (commonDir: string, top: string) => string;
type ReviewRecord = {
	readonly records: readonly (PacketLine | FixPacketLine | ReviewLine)[];
	readonly doubts: readonly Doubt[];
};
/** An intent packet, and the hash of the slice text it shows (src/review-log.ts). */
export type IntentPacketLine = Omit<Facts, "commit"> & {
	readonly kind: "intent-packet";
	readonly text_sha256: string;
};

export declare const intentShard: (commonDir: string, top: string) => string;
export declare const readIntentPackets: (
	commonDir: string,
	top: string,
) => {
	readonly records: readonly IntentPacketLine[];
	readonly doubts: readonly Doubt[];
};
export declare const readReviewRecord: (commonDir: string) => ReviewRecord;
/** The part of it that the sessions of the worktree at `top` wrote. */
export declare const readOwnReviews: (
	commonDir: string,
	top: string,
) => ReviewRecord;
