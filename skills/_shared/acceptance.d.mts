// Types of acceptance.mjs, for src/ and the TypeScript tests (allowJs is off).

import type { LastAnswer, Provenance } from "./approval.mjs";
import type { Question } from "./bound-question.mjs";

/** A yes of the developer, and when its question was asked, where that is told. */
export type HumanYes = Omit<LastAnswer, "worktree">;

/** One acceptance as it is kept on disk. */
export type AcceptanceRecord = {
	/** The full id of the accepted commit. */
	readonly commit: string;
	/** The content_hash of the approved copy that governed then. */
	readonly contract_hash: string;
	/** The local branch that held the commit then, or null when it could not be told. */
	readonly build_branch?: string | null;
	readonly recorded_at: string;
	readonly provenance: Provenance | null;
	/** Why there is no provenance; only beside a null one. */
	readonly provenance_note?: string;
	/** What the developer knowingly accepted without; absent when nothing. */
	readonly unproven?: Unproven;
	/** True when `odin accept` found every other proof on record; absent on a record from
	    before it said so. */
	readonly proofs_checked?: boolean;
};

/** The proofs an acceptance was given without, and why they could not be made. */
export type Unproven = {
	readonly proofs: readonly string[];
	readonly reason: string;
};

type AcceptanceRefusal = {
	readonly decision: "refused";
	readonly reason: string;
	readonly changes: readonly string[];
	/** What to ask the developer, when nobody asked them. */
	readonly question: Question | null;
};

export type AcceptanceResult =
	| {
			readonly decision: "recorded";
			readonly path: string;
			readonly record: AcceptanceRecord;
	  }
	| AcceptanceRefusal;

export declare const planAcceptance: (
	artifact: string,
	rev: string,
	root?: string,
) =>
	| {
			readonly decision: "plain";
			/** The full id, and the worktree it was resolved in. */
			readonly commit: string;
			readonly worktree: string;
			/** The contract that holds now, and when it was approved (ms), if that is told. */
			readonly contract: {
				readonly hash: string;
				readonly at: number | undefined;
			};
	  }
	| AcceptanceRefusal;

export declare const recordAcceptance: (
	artifact: string,
	rev: string,
	root?: string,
	options?: {
		/** `<path:line>` where the acceptance is written; then no human answer is claimed. */
		readonly evidence?: string | undefined;
		readonly unproven?: Unproven | undefined;
		/** True when the caller found every other proof on record. */
		readonly checked?: boolean;
		/** What the question tells the developer beside the slice. */
		readonly notes?: readonly string[] | undefined;
		/** The yes that the caller matched with the very question it asked: the record
		    comes from this one, and no other is looked for. */
		readonly answer?: HumanYes | undefined;
		readonly now?: number;
		readonly windowMs?: number;
	},
) => AcceptanceResult;
export declare const acceptancesOf: (artifact: string) => {
	/** The governing record, or null when there is none. */
	readonly latest: AcceptanceRecord | null;
	/** Every record, the latest first. */
	readonly all: readonly AcceptanceRecord[];
};
/** What is wrong with the shape of a parsed record, or null. */
export declare const acceptanceProblem: (record: unknown) => string | null;
export declare const governingContract: (artifact: string) =>
	| {
			readonly hash: string;
			/** When the approval was recorded (ms); undefined with no sidecar. */
			readonly at: number | undefined;
			readonly problem?: undefined;
	  }
	| {
			readonly problem: string;
			readonly changes: readonly string[];
			readonly hash?: undefined;
	  };
/** Why the contract that `record` was made under no longer governs, or null. */
export declare const staleContract: (
	artifact: string,
	record: AcceptanceRecord,
) => string | null;
export declare const hasPreflightLog: (artifact: string) => boolean;
export declare const preflightLogs: (artifact: string) => string[];
export declare const isAncestor: (
	root: string,
	commit: string,
	tip: string,
) => boolean;
