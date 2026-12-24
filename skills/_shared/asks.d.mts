// Types of the reading part of asks.mjs, for src/ (allowJs is off).

export type AskPlace = {
	/** The worktree's realPosix top folder. */
	readonly worktree: string;
	readonly branch: string;
	readonly commonDir: string;
};

export type OpenAsk = {
	/** When it was asked (ms). */
	readonly at: number;
	/** The session that asked, or null when its marker names none. */
	readonly session: string | null;
	/** The subagent of that session that asked, or null for its main conversation. */
	readonly agent: string | null;
	/** What was asked: each header, and the sha256 of its text. None when the marker does
	    not say. */
	readonly questions: readonly {
		readonly header: string | null;
		readonly question_sha256: string | null;
	}[];
	/** The marker file, absolute, with `/`. */
	readonly marker: string;
};

export declare const sessionAsks: (
	commonDir: string,
	sessions: ReadonlySet<string>,
) => {
	readonly asks: readonly OpenAsk[];
	/** Why the open ones cannot be told, or null. */
	readonly untold: string | null;
};

export declare const openAsks: (place: AskPlace) => {
	/** Newest first. */
	readonly asks: readonly OpenAsk[];
	/** Why it cannot be told which of `asks` are open, or null when all are. */
	readonly untold: string | null;
	/** What could not be read. */
	readonly diagnostics: readonly string[];
};
