// Types of shell-need.mjs, for src/ (allowJs is off).

export declare const lineProblem: (line: string) => string | null;
export declare const lostBackslash: (line: string) => string | null;
export declare const wordsProblem: (
	words: readonly string[],
) => { readonly at: number; readonly problem: string } | null;
