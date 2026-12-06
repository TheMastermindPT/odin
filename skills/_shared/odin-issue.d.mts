// Types of the queue-reading part of odin-issue.mjs, for src/ (allowJs is off).

/** One pending draft's metadata, as `draft` wrote it. */
export type DraftMeta = { readonly [field: string]: unknown };

export declare const issuesDir: (common: string) => string;
/** The pending drafts' metadata, oldest first; a missing queue is empty. Throws when the
    queue cannot be read or a draft is malformed. */
export declare function pendingDrafts(dir: string): DraftMeta[];

/** The terms of the ODIN_PRIVATE_TERMS file (or `path`), one per line, `#` lines and
    blank lines skipped; none when unset or empty. Throws when the file cannot be read. */
export declare function privateTerms(path?: string): string[];
/** A private term as a pattern: any case, its regex characters taken literally. */
export declare const privateTermPattern: (term: string) => RegExp;
