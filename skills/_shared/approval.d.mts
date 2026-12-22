// Types of approval.mjs, for src/ and the TypeScript tests (allowJs is off).

/** One question of the latest human answer: its header, the sha256 of its text and
    the picked option label (`other` for free text, null when unanswered). */
export type AnsweredQuestion = {
	readonly header: string | null;
	readonly question_sha256: string;
	readonly answer: string | null;
};

/** Where an approval came from: the latest human answer of the worktree. */
export type Provenance = {
	readonly asked_at: string;
	readonly session_id: string | null;
	readonly questions: readonly AnsweredQuestion[];
};

export type ApprovalResult =
	| {
			readonly decision: "keep";
			readonly copy: string;
			readonly contentHash: string;
	  }
	| {
			readonly decision: "recorded";
			readonly copy: string;
			readonly contentHash: string;
			readonly provenance: Provenance | null;
			/** Why there is no provenance; null when there is one. */
			readonly provenanceNote: string | null;
	  }
	| {
			readonly decision: "ask";
			readonly reason: string;
			readonly changes: readonly string[];
	  }
	| { readonly decision: "invalid"; readonly errors: readonly string[] };

export declare const checkApproval: (
	artifact: string,
	root?: string,
) => ApprovalResult;
export declare const recordApproval: (
	artifact: string,
	slices?: readonly string[],
	root?: string,
	clock?: { readonly now?: number; readonly windowMs?: number },
) => ApprovalResult;
export declare const approvalFile: (file: string, cwd?: string) => string;

/** What the newest approved copy's sidecar says about provenance. */
export type ProvenanceState = "recorded" | "none" | "legacy";

export type ApprovalInspection =
	| { readonly state: "none" }
	| { readonly state: "unknown"; readonly reason: string }
	| {
			readonly state: "matches";
			readonly copy: string;
			readonly provenance: ProvenanceState;
	  }
	| {
			readonly state: "append-only";
			readonly copy: string;
			readonly provenance: ProvenanceState;
	  }
	| {
			readonly state: "reopens";
			readonly copy: string;
			readonly changes: readonly string[];
			readonly provenance: ProvenanceState;
	  };

export declare const inspectApproval: (artifact: string) => ApprovalInspection;

/** How long a human answer counts, and how far ahead of this clock it may be stamped. */
export declare const ANSWER_WINDOW_MS: number;
export declare const CLOCK_AHEAD_MS: number;

/** The git place an approval (or a decision) on `artifact` is recorded from. */
export type ApprovalPlace =
	| {
			readonly gitDir: string;
			readonly commonDir: string;
			readonly worktree: string;
			readonly outside?: undefined;
			readonly problem?: undefined;
	  }
	| { readonly outside: true; readonly problem?: undefined }
	| { readonly problem: string; readonly outside?: undefined };

export declare const approvalPlaceOf: (
	artifact: string,
	root?: string,
) => ApprovalPlace;

/** The decision of `odin run` that an answer was given to, and what it may prove. */
export type KeptDecision = {
	readonly id: string;
	readonly state: string;
	readonly feature: string | null;
	/** The slice file it is about; null for the whole feature. */
	readonly file: string | null;
	readonly grants: "accept" | "approve" | null;
};

/** The latest human answer as the cycle hook keeps it, or as src/run-answer.ts does. */
export type LastAnswer = {
	readonly at: string;
	readonly session_id?: string | null;
	readonly worktree: string | null;
	readonly questions: readonly AnsweredQuestion[];
	/** When its question was asked; only from `odin run`. */
	readonly question_at?: string | null;
	/** Only of an answer that src/run-decision.ts kept. */
	readonly decision?: KeptDecision;
	/** The answer that was there before one to a decision of `odin run`. */
	readonly replaced?: LastAnswer;
};

export declare const readLastAnswer: (file: string) =>
	| {
			readonly last: LastAnswer;
			readonly none?: undefined;
			readonly problem?: undefined;
	  }
	| {
			readonly none: true;
			readonly last?: undefined;
			readonly problem?: undefined;
	  }
	| {
			readonly problem: string;
			readonly last?: undefined;
			readonly none?: undefined;
	  };

export declare const isFreshHere: (
	last: LastAnswer,
	worktree: string,
	clock: { readonly now: number; readonly windowMs: number },
) => boolean;
