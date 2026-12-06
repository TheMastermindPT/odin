// packet-types.ts — the names `odin packet` gives its strings, so a signature says which
// kind of path or text it takes. Plain aliases: a value is checked where it is read
// (packet-input.ts), not at every call.

/** A canonical absolute path, `/`-separated. */
export type AbsPath = string;
/** A repository-relative path, `/`-separated, as git prints it. */
export type RepoPath = string;
/** A path as the caller typed it on the command line. */
export type GivenPath = string;
/** A git revision as given, or the full commit id it names. */
export type Rev = string;
/** A feature folder's slug (`.odin/artifacts/features/<slug>/`). */
export type Slug = string;
/** A slice id (`### Test Contract: <id>`). */
export type SliceId = string;
/** A document's `content_hash` (validate-artifact.mjs contentHashOf). */
export type ContentHash = string;
/** Markdown text, LF line ends. */
export type Markdown = string;
/** The diagnostics a packet section adds, one line each. */
export type Notes = string[];

/** What `data.sections.guardrails.glossary` says of a present GLOSSARY.md: its size
    (CRLF read as LF), what the caps kept, and which cap cut it (null: none did). */
export type GlossaryData = {
	readonly path: string;
	readonly lines: number;
	readonly bytes: number;
	readonly kept_lines: number;
	readonly kept_bytes: number;
	readonly truncated: "lines" | "bytes" | null;
};

/** A code fence the kept glossary opens and never closes: its 1-based opening line and
    its marker and run length, so the packet closes it before its next section. */
export type UnclosedFence = {
	readonly line: number;
	readonly marker: "`" | "~";
	readonly ticks: number;
};

/** A present GLOSSARY.md: its data, the text the caps kept (LF line ends, never cut
    inside a code fence) and the fence the author left open in it, if any. */
export type Glossary = {
	readonly data: GlossaryData;
	readonly kept: Markdown;
	readonly unclosed: UnclosedFence | null;
};
