// Types of said-yes.mjs, for the TypeScript tests (allowJs is off).

export declare function onYesTo<T>(
	artifact: string,
	root: string,
	act: () => T,
	now?: number,
): T;
