// Types of the reading side of open-choices.mjs, for src/ (allowJs is off).

/** What one reader named of a contract. */
export type OpenReport = {
	readonly at: string;
	/** Whether a night was on when it was read. */
	readonly night: boolean;
	/** How many choices the reader's result line counts, or null when it does not say. */
	readonly count: number | null;
	readonly lines: readonly {
		readonly kind: "counted" | "small";
		readonly said: string;
	}[];
};

export declare const readOpen: (
	common: string,
	text_sha256: string,
) => {
	readonly reports: readonly OpenReport[];
	readonly problems: readonly string[];
};
