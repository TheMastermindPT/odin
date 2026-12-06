// Types of frontmatter.mjs, for src/ (allowJs is off).

export type Frontmatter = { readonly [field: string]: string };

export declare function parseFrontmatter(text: string): Frontmatter;
/** Throws an Error naming the first problem. */
export declare function parseFrontmatterStrict(text: string): {
	readonly fm: Frontmatter;
	readonly body: string;
};
export declare function splitFrontmatter(text: string): {
	readonly fm: Frontmatter;
	readonly body: string;
};
