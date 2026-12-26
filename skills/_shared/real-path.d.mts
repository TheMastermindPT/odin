// Types of real-path.mjs, for the TypeScript tests (allowJs is off).

export declare const isNetworkPath: (path: string) => boolean;
export declare const realPath: (path: string) => string;
export declare const realPosix: (path: string) => string;
export declare const realArg: (path: string, base?: string) => string;
export declare const shownPath: (path: string, top: string) => string;
export declare const longPath: (path: string) => string;
export declare const cwdPath: (path: string) => string;
export declare const useRealCwd: () => string;
