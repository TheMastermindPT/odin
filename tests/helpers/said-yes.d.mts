// Types of said-yes.mjs, for the TypeScript tests (allowJs is off).

export declare function onYesTo<T>(
	artifact: string,
	root: string,
	act: () => T,
	yes?: { readonly now?: number; readonly commit?: string },
): T;
