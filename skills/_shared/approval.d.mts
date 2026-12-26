// Types of approval.mjs, for src/ and the TypeScript tests (allowJs is off).

import type { Question } from "./bound-question.mjs";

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

export declare const isProvenance: (value: unknown) => value is Provenance;

/** `warnings`: what the validator says beside its errors, never a reason to refuse. */
export type ApprovalResult = { readonly warnings: readonly string[] } & (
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
			/** What to ask the developer; null when a refusal is no missing answer. */
			readonly question: Question | null;
	  }
	| { readonly decision: "invalid"; readonly errors: readonly string[] }
);

export declare const checkApproval: (
	artifact: string,
	root?: string,
	slices?: readonly string[],
	options?: { readonly isBuild?: boolean },
) => ApprovalResult;
export declare const recordApproval: (
	artifact: string,
	slices?: readonly string[],
	root?: string,
	options?: {
		readonly isBuild?: boolean;
		readonly now?: number;
		readonly windowMs?: number;
	},
) => ApprovalResult;
export declare const approvalFile: (file: string, cwd?: string) => string;

export { inspectApproval } from "./approval-match.mjs";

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
	/** What a yes would have proven, also when the answer is none; absent when the
	    question offered none, or an older odin kept it. */
	readonly asks?: "accept" | "approve";
	/** For an approval: the text of each contract file when it was asked, by its real
	    path. */
	readonly contracts?: { readonly [path: string]: string };
	/** For an acceptance: the commits that the work stood at when it was asked. */
	readonly commits?: readonly string[];
};

/** What ties the answer of one question to what it named (bound-question.mjs): the place of
    the option among how many, or the hashes of the names and the commit ids. */ export type AnswerMark =
	| { readonly option: number | null; readonly of: number }
	| {
			readonly names: readonly string[];
			readonly commits: readonly string[];
			/** The kinds of yes that it offered. */
			readonly asks: readonly string[];
	  };

/** The latest human answer as the cycle hook keeps it, or as src/run-answer.ts does. */
export type LastAnswer = {
	readonly at: string;
	readonly session_id?: string | null;
	readonly worktree: string | null;
	readonly questions: readonly AnsweredQuestion[];
	/** One for each question, null for one that names nothing; absent when none does. */
	readonly marks?: readonly (AnswerMark | null)[];
	/** When its question was asked; only from `odin run`. */
	readonly question_at?: string | null;
	/** The kept decision, about something else, that it took the place of
	    (kept-answer.mjs). */
	readonly before?: LastAnswer;
	/** Only of an answer that src/run-decision.ts kept. */
	readonly decision?: KeptDecision;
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
