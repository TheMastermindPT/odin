// Types of kept-answer.mjs, for src/ (allowJs is off).

import type { LastAnswer } from "./approval.mjs";

export declare const chainOf: (
	last: LastAnswer | undefined,
) => readonly LastAnswer[];

export declare const withKept: (
	last: LastAnswer,
	old: LastAnswer | undefined,
) => LastAnswer;
