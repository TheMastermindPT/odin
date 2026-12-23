// Types of overlap-answers.mjs, for src/ (allowJs is off).

import type { LastAnswer } from "./approval.mjs";

export declare const isOverlapId: (text: unknown) => boolean;
export declare const keepOverlapAnswers: (
	commonDir: string,
	last: Pick<LastAnswer, "at" | "questions">,
) => void;
export declare const overlapAnswerAt: (
	commonDir: string,
	id: string,
) => string | null;
