// Types of the reading part of handoff.mjs, for src/ (allowJs is off).

export type HandoffRecord = {
	readonly v: 1;
	readonly time?: string | null;
	readonly next: string;
	readonly artifact?: {
		readonly path: string;
		readonly content_hash: string;
	} | null;
	readonly slice?: string | null;
	readonly lane?: string | null;
	readonly branch?: string | null;
	readonly decisions?: readonly string[];
};

export declare const HANDOFF_FILE: string;
export declare class HandoffUnreadable extends Error {}
export declare function parseHandoff(text: string): HandoffRecord;
export declare function handoffDrift(
	rec: HandoffRecord,
	top: string,
): "changed" | "missing" | null;
