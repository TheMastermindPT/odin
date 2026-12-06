// Types of link-check.mjs, for src/ (allowJs is off).

export declare const linkProblem: (path: string) => string | null;
/** Throws when a folder on the way to the repo-relative `path`, or the path itself, is
    a link. */
export declare const refuseLinks: (root: string, path: string) => void;
