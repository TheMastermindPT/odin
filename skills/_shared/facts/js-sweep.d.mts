// Types of js-sweep.mjs, for src/facts-sweep-js.ts (allowJs is off).

import type { BrokenFile, Disagreement, Reason } from "./sweep.d.mts";

/** The ast-grep that read the files: where it is, its version, how it was chosen. */
export type AstGrepTool = {
	readonly bin: string;
	readonly version: string;
	readonly how: "configured" | "PATH";
};

export type JsSweepSummary = {
	readonly status: "ok" | "unavailable" | "broken";
	readonly why: string | null;
	/** Null when none is usable, or there was no file to read. */
	readonly tool: AstGrepTool | null;
	readonly calls: number;
	readonly ms: number;
	readonly files: number;
	readonly tests: number;
	readonly compared: number;
	readonly agreed: number;
	readonly disagreed: number;
	readonly unsure: number;
	readonly unsure_files: number;
	readonly scanner_unread: number;
	readonly scanner_unread_files: number;
	readonly broken_files: number;
	readonly broken_tests: number;
	readonly unavailable_files: number;
	readonly unavailable_tests: number;
	readonly unreadable: number;
	readonly titles_compared: number;
	readonly titles_disagreed: number;
	/** Tests whose title is not written out: seen by ast-grep only, never compared. */
	readonly computed_titles: number;
};

/** A title with `${…}` parts a reader of titles gets wrong; `scanner` is what it read. */
export type TitleDisagreement = {
	readonly path: string;
	readonly test: string;
	readonly differs: "title cut" | "title pattern";
	readonly scanner: string | null;
};

export type JsSweep = {
	readonly summary: JsSweepSummary;
	readonly disagreements: readonly Disagreement[];
	readonly title_disagreements: readonly TitleDisagreement[];
	readonly unsure: readonly Reason[];
	readonly scanner_unread: readonly Reason[];
	readonly broken: readonly BrokenFile[];
	readonly unreadable: readonly {
		readonly path: string;
		readonly why: string;
	}[];
	readonly notes: readonly string[];
	readonly lines: readonly Record<string, unknown>[];
};

export declare const sweepJsFacts: (options: {
	readonly top: string;
	readonly folder?: string;
}) => JsSweep;
