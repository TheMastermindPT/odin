// Types of interrupted-choice.mjs, for src/ (allowJs is off).

export type InterruptedOption = "resume" | "anew" | "notNow";
export declare const INTERRUPTED_LABELS: Readonly<
	Record<InterruptedOption, string>
>;
export declare const UNCOMMITTED_LABELS: Readonly<
	Record<"goOn" | "finish", string>
>;
export declare const numbered: (label: string, at: number) => string;
export declare const interruptedOptions: (
	isResumable: boolean,
) => readonly InterruptedOption[];
