// Types of night-intro.mjs, for src/ (allowJs is off).

/** What the night does and does not do, in five lines. */
export declare const INTRO: readonly string[];
/** Notes that this person has been told: null once the note is there, else why not. */
export declare const noteIntroduced: (
	env: NodeJS.ProcessEnv,
	cwd: string,
) => string | null;
/** INTRO the first time this person on this computer is told, which is noted, else no
    line. */
export declare const introduceOnce: (
	env: NodeJS.ProcessEnv,
	cwd: string,
) => readonly string[];
