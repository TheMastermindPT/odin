// Types of fences.mjs's parseFences, for src/ (allowJs is off).

type FenceLines = {
	readonly start: number;
	readonly marker: "`" | "~";
	readonly ticks: number;
	readonly info: string;
	readonly lang: string;
	readonly lines: readonly string[];
};

export type Fence = FenceLines & { readonly end: number };

export declare function parseFences(text: string): {
	readonly fences: readonly Fence[];
	readonly unterminated: FenceLines | null;
};
