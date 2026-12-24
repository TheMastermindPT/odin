// Types of night-offer.mjs, for src/ (allowJs is off).

export declare const offerFile: (common: string) => string;
/** Why the file of the last offer cannot be read, or null. */
export declare const offerProblem: (common: string) => string | null;
/** Brings the offer of this evening back an hour after `now`: `again`, null when the
    evening ends before that. */
export declare const offerLater: (
	common: string,
	now: Date,
) => { readonly again: Date | null };
