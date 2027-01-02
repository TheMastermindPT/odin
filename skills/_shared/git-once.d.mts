// Types of git-once.mjs, for src/ (allowJs is off).

export declare const askingOnce: <T>(run: () => T) => T;
export declare const isAskingOnce: () => boolean;
export declare const askOnce: <T extends { readonly status: number | null }>(
	cwd: string,
	args: readonly string[],
	ask: () => T,
) => T;
