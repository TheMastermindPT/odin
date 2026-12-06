// Types of worktrees.mjs, for src/ and the TypeScript tests (allowJs is off).

/** One stanza of `git worktree list --porcelain`. */
export type Worktree = {
	/** As git printed it (parseWorktreePorcelain), or realPosix (listWorktrees). */
	readonly path: string;
	/** Null for a bare repository or an unborn branch. */
	readonly head: string | null;
	/** Without `refs/heads/`; null when detached or bare. */
	readonly branch: string | null;
	readonly detached: boolean;
	readonly bare: boolean;
	readonly locked: boolean;
	readonly lockedReason: string | null;
	readonly prunable: boolean;
	readonly prunableReason: string | null;
};

export declare const parseWorktreePorcelain: (text: string) => Worktree[];
export declare const listWorktrees: (cwd: string) => Worktree[];
