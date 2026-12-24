// Types of night.mjs, for src/ (allowJs is off).

/** The longest a night may last, in milliseconds. */
export declare const MAX_NIGHT_MS: number;

/** The git common dir of the repository `cwd` is in, or why there is none. */
export declare const nightHome: (
	cwd: string,
) =>
	| { readonly common: string; readonly problem?: undefined }
	| { readonly common?: undefined; readonly problem: string };
/** The night's folder; throws when a link leads it elsewhere. */
export declare const nightDir: (common: string) => string;
export declare const stateFile: (common: string) => string;
/** The text of the state file for a night between two times. */
export declare const stateText: (from: Date, until: Date) => string;

export type Night = {
	readonly on: boolean;
	/** The start and the end, only while it is on. */
	readonly from: Date | null;
	readonly until: Date | null;
	/** Why the state file that is there counts as off. */
	readonly problem: string | null;
};
export declare const readNight: (common: string, now?: number) => Night;
/** `date` as `HH:MM` on this computer's clock. */
export declare const clockOf: (date: Date) => string;

/** One postponed command. `folder` is where it was started; `place` the one folder it acts
    in, null when there is none to tell, with the `branch` and `commit` checked out there.
    `unsure` says why the command may not be about them. */
export type PostponedAction = {
	readonly at: string;
	readonly folder: string;
	readonly place: string | null;
	readonly branch: string | null;
	readonly commit: string | null;
	readonly unsure: string | null;
	readonly kind: string;
	readonly command: string;
};
export type PostponedLine = { readonly n: number } & (
	| { readonly action: PostponedAction; readonly problem: null }
	| { readonly action: null; readonly problem: string }
);
/** The list in order; throws when it cannot be read. */
export declare const postponed: (common: string) => PostponedLine[];
export declare const countPostponed: (common: string) => number;
/** Takes lines off the list; their numbers are never used again. */
export declare const removePostponed: (
	common: string,
	numbers: readonly number[],
) => void;
