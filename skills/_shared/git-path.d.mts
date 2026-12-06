// Types of git-path.mjs, for src/ (allowJs is off).

/** The body of a path git quoted, its escapes and octal bytes read as UTF-8. */
export declare const unescaped: (body: string) => string;
/** The `{ path, added, deleted }` records of a `--numstat -z` output. */
export declare const numstatRecords: (
	out: string,
) => { path: string; added: number; deleted: number }[];
/** `paths` in chunks small enough for one git call each. */
export declare function pathChunks(paths: readonly string[]): string[][];
/** A header token as the path it names: a trailing tab dropped, a quoted path read
    unquoted. Any `a/` or `b/` prefix is kept. */
export declare const unquoted: (token: string) => string;
