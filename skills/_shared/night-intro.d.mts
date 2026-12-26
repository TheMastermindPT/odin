// Types of night-intro.mjs, for src/ (allowJs is off).

/** What the night does and does not do, in five lines. */
export declare const INTRO: readonly string[];
/** Notes that this person has been told: null once the note is there, else why not. */
export declare const noteIntroduced: (
	env: NodeJS.ProcessEnv,
	cwd: string,
) => string | null;
