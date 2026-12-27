// Types of test-contract.mjs's contractSections, for src/ (allowJs is off).

export type ContractSection = {
	readonly id: string;
	readonly line: number;
	readonly body: readonly { readonly line: string; readonly no: number }[];
};

export declare const contractSections: (
	text: string,
) => readonly ContractSection[];

/** What a behavior bullet says, without its ID; null for any other line. */
export declare const behaviorText: (line: string) => string | null;

export type ContractTest = { readonly path: string; readonly title?: string };

export type ContractBehavior = {
	readonly id: string;
	readonly line: number;
	readonly tests: readonly ContractTest[];
	readonly unchecked: readonly {
		readonly line: number;
		readonly text: string;
	}[];
	readonly pin: boolean;
	/** `Expected red: none — refactor pin`: green at the base and the candidate. */
	readonly refactorPin: boolean;
	readonly redAt: readonly string[];
};

type ContractProblem = {
	readonly line: number;
	readonly problem: string;
	/** A sentence for the developer who accepts the work, without a line number. */
	readonly said: string;
};
/** The sha256 of the contract's behavior and TDD-exempt bullets. */
export declare const contractHash: (text: string, sliceId: string) => string;

export declare const parseTestContract: (
	text: string,
	sliceId: string,
) => {
	readonly behaviors: readonly ContractBehavior[];
	readonly exempt: readonly number[];
	/** What would pass without a test, and what may be a behavior or a note. */
	readonly faults: readonly ContractProblem[];
	readonly doubts: readonly ContractProblem[];
};
