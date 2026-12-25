// Types of test-contract.mjs's contractSections, for src/ (allowJs is off).

export type ContractSection = {
	readonly id: string;
	readonly line: number;
	readonly body: readonly { readonly line: string; readonly no: number }[];
};

export declare const contractSections: (
	text: string,
) => readonly ContractSection[];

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

/** The sha256 of the contract's behavior and TDD-exempt bullets. */
export declare const contractHash: (text: string, sliceId: string) => string;

/** The files the contract's `Test support:` lines name. */
export declare const contractSupport: (
	text: string,
	sliceId: string,
) => readonly string[];

export declare const parseTestContract: (
	text: string,
	sliceId: string,
) => {
	readonly behaviors: readonly ContractBehavior[];
	readonly exempt: readonly number[];
};
