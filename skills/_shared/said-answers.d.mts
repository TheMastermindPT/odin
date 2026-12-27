// Types of said-answers.mjs, for src/ (allowJs is off).

export declare const keepAnswers: (
	commonDir: string,
	who: {
		readonly at: string;
		readonly session_id: string | null;
		readonly worktree: string | null;
	},
	questions: readonly unknown[],
	given: readonly (string | null)[],
) => void;

export declare const forgetNoes: (
	commonDir: string,
	worktree: string,
	isIt: (answer: {
		readonly header: string | null;
		readonly question_sha256: string;
		readonly answer: string | null;
	}) => boolean,
) => void;
