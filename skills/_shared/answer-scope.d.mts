// Types of answer-scope.mjs, for src/ (allowJs is off).

import type { AnsweredQuestion } from "./approval.mjs";

/** Whether one of the labels picked is "Request changes". */
export declare const isRequestForChanges: (answer: {
	readonly questions: readonly AnsweredQuestion[];
}) => boolean;
