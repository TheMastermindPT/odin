// Types of shell-need.mjs, for src/ (allowJs is off).

import type { OdinConfig } from "./odin-config.mjs";

export declare const lineProblem: (line: string) => string | null;
export declare const lostBackslash: (line: string) => string | null;
export declare const wordsProblem: (
	words: readonly string[],
) => { readonly at: number; readonly problem: string } | null;
export declare const commandProblem: (
	name: "suite.command" | "mutation.command",
	words: readonly string[] | null,
) => string | null;
export declare const commandProblems: (
	config: Pick<OdinConfig, "suite" | "mutation">,
) => string[];
