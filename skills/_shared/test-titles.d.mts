// Types of test-titles.mjs's isTitledBy, for src/ (allowJs is off).

/** True when the title `title` of a test in the file at `path` is named by the behavior
    `id`: a whole `<id>:` prefix, or in a `.py` file a `test_<id>` function name. */
export declare const isTitledBy: (
	title: string,
	id: string,
	path: string,
) => boolean;
