// Types of ast-grep-tool.mjs, for src/ (allowJs is off).

export declare const AST_GREP_MIN_VERSION: string;
export declare const AST_GREP_INSTALL: {
	readonly win32: string;
	readonly darwin: string;
	readonly linux: string;
	readonly page: string;
};
export declare const astGrepInstall: (platform?: NodeJS.Platform) => string;
export declare const isOldAstGrep: (version: string) => boolean;
export declare const astGrepNeeded: (why: string) => string;
