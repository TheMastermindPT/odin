// Types of bound-question.mjs, for src/ (allowJs is off).

/** One question as AskUserQuestion takes it. */
export type Question = {
	readonly header: string;
	readonly question: string;
	readonly options: readonly {
		readonly label: string;
		readonly description: string;
	}[];
};

/** A question of Odin's, with what a yes to it covers. */
export type Asked = { readonly id: string; readonly question: Question };

/** One slice that an acceptance is asked for. */
export type ToAccept = {
	readonly artifact: string;
	readonly hash: string;
	readonly commit: string;
	readonly notes?: readonly string[];
};

export declare const CHOICES: Readonly<
	Record<
		"accept" | "approve" | "changes",
		readonly [label: string, description: string]
	>
>;

export declare const QUESTION_MAX: number;

export declare const acceptQuestion: (slices: readonly ToAccept[]) => Asked;

/** What a yes to waiveQuestion covers: `gap` is a hash of all that is missing and why. */
type Waived = {
	readonly name: string;
	readonly hash: string;
	readonly commit: string;
	readonly gap: string;
};

export declare const waiveQuestion: (
	slice: Omit<Waived, "name"> & { readonly artifact: string },
	text: string,
) => Asked & { readonly items: readonly [Waived] };
