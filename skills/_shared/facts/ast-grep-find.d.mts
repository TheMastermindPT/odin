// Types of facts/ast-grep-find.mjs's usableAstGrep, for src/ (allowJs is off).

export type AstGrepSearch = {
	readonly root: string;
	/** `.odin/config.json` `facts.astGrep`. */
	readonly configured?: string | undefined;
	readonly env?: NodeJS.ProcessEnv;
};

export declare const usableAstGrep: (search: AstGrepSearch) =>
	| {
			readonly bin: string;
			readonly how: "configured" | "PATH";
			readonly version: string;
	  }
	| { readonly why: string };
