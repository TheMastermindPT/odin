// Types of reprove-groups.mjs, for src/ (allowJs is off).

/** `odin reprove-red` calls, those that make the same run joined into one. */
export declare const groupedLines: (lines: readonly string[]) => string[];
/** For each call, in order, the line to run for it: joined, or itself. */
export declare const joinedLines: (lines: readonly string[]) => string[];
export declare const MAX_LINE: number;
