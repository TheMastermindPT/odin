// Types of approval-match.mjs, for src/ and the TypeScript tests (allowJs is off).

export declare const contentHashOf: (text: string) => string;

/** The hash of a text that a question is about: all of it but the `content_hash` stamp. */
export declare const askedHashOf: (text: string) => string;

/** An artifact's `content_hash` stamp against its body, whose hash is `hash`. */
export type Stamp =
	| { readonly state: "none"; readonly hash: string }
	| {
			readonly state: "fresh" | "stale";
			readonly recorded: string;
			readonly hash: string;
	  };
export declare const stampOf: (text: string) => Stamp;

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

/** When the sidecar of an approved copy says it was recorded (ms), or undefined without a
    sidecar. Throws when that cannot be read or the copy changed since. */
export declare const sidecarTime: (copy: string) => number | undefined;
