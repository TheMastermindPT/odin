// Types of checkout-notes.mjs, for src/ (allowJs is off).

/** What `run()` returned, and the lines noted about the checkout while it ran. */
export declare const collectNotes: <T>(run: () => T) => {
	readonly value: T;
	readonly notes: readonly string[];
};
