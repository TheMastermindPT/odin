// Types of main-checkout.mjs, for src/ and the TypeScript tests (allowJs is off).

/** The nearest folder at or above `start` that holds a `.git`; null when none does. */
export declare const repoRootOf: (start: string) => string | null;
/** The main checkout (realPosix) of the linked worktree at `root`; null when it is none,
    or its repository is bare. Throws when its `.git` file does not say. */
export declare const mainCheckoutOf: (root: string) => string | null;
/** `given` (from `cwd`), or the same `.odin/` file in the main checkout when only that one
    is there. */
export declare const foundPath: (given: string, cwd?: string) => string;
