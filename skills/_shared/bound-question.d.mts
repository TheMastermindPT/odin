// Types of bound-question.mjs, for src/ (allowJs is off).

import type { AnswerMark } from "./approval.mjs";

/** One question as AskUserQuestion takes it. */
export type Question = {
	readonly header: string;
	readonly question: string;
	readonly options: readonly {
		readonly label: string;
		readonly description: string;
	}[];
};

export declare const CHOICES: Readonly<
	Record<
		"accept" | "approve" | "changes",
		readonly [label: string, description: string]
	>
>;

export declare const marksOf: (
	questions: readonly unknown[],
	answers: readonly { readonly answer: string | null }[],
) => { readonly marks?: readonly (AnswerMark | null)[] };

export declare const acceptQuestion: (about: {
	readonly artifact: string;
	readonly hash: string;
	readonly commit: string;
	readonly notes?: readonly string[];
}) => {
	readonly id: string;
	readonly yes: number;
	readonly question: Question;
};
