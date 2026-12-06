// cross-patch.ts — reads a `git diff` patch line by line for the pre-send gate
// (cross-gate.ts): which repository file each line is from, and the paths a header
// line names. A line's file is the `b/` path of the last `diff --git a/<x> b/<y>`
// header, then of its `rename to` or `copy to` header, then of its `+++ b/<y>` header;
// a deleted file keeps its `diff --git` path, since its `+++` is `/dev/null`. The
// `diff --git`, `rename from|to`, `copy from|to`, `---` and `+++` headers name their
// paths (`/dev/null` is none), so both ends of a rename or copy are gated. An unquoted
// `diff --git` line naming two different paths is never split (a ` b/` can be inside a
// name): its paths come from the rename or copy headers. Inside a hunk (after
// `@@ -a,b +c,d @@`, until its b old and d new lines are read) every line is content, so
// a removed line such as `-- a/x` never reads as a `---` header. A path git quotes (one
// with a space, a quote, a control character or a non-ASCII byte) is read unquoted:
// every C escape (`\a \b \f \n \r \t \v \\ \"`) and octal byte, the bytes read as UTF-8.
// No text is kept beyond the line it came from.

import { unquoted } from "../skills/_shared/git-path.mjs";

export type PatchLine = {
	/** 1-based. */
	readonly line: number;
	readonly text: string;
	/** The repository file the line is from; null before the first header. */
	readonly source: string | null;
	/** The paths a header line names; none for any other line. */
	readonly paths: readonly string[];
};

type State = {
	readonly source: string | null;
	readonly old: number;
	readonly new: number;
};

const START: State = { source: null, old: 0, new: 0 };

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';
const QUOTED_FIRST = new RegExp(`^(${QUOTED}) (.+)$`);
const QUOTED_LAST = new RegExp(`^(.+) (${QUOTED})$`);
const MOVE = /^(?:rename|copy) (from|to) (.+)$/;

const GIT_HEADER = "diff --git ";

/** The path of a `diff --git`, `---` or `+++` token, read unquoted, without its `a/`
    or `b/` prefix (the run asks git for those two); null for /dev/null. */
const pathOf = (token: string): string | null => {
	const path = unquoted(token);
	return path === "/dev/null" ? null : path.replace(/^[ab]\//, "");
};

/** A patch line as read, with the state of the lines before it. */
type At = { readonly state: State; readonly text: string };

type Step = { readonly state: State; readonly paths: readonly string[] };

/** The two tokens of a `diff --git <a> <b>` line: an `a/P b/P` pair split at its middle
    (the usual case, safe with spaces), else at a quoted token's edge. An unquoted pair
    of two different paths (a rename or copy) is never split: a ` b/` can be inside a
    name, so its paths come from the `rename`/`copy` headers instead. */
const gitTokens = ({ text }: At): readonly string[] => {
	const rest = text.slice(GIT_HEADER.length);
	const mid = (rest.length - 1) / 2;
	if (rest[mid] === " " && rest.slice(2, mid) === rest.slice(mid + 3))
		return [rest.slice(0, mid), rest.slice(mid + 1)];
	const match = QUOTED_FIRST.exec(rest) ?? QUOTED_LAST.exec(rest);
	return match ? match.slice(1, 3) : [];
};

/** A `rename from|to` or `copy from|to` header: the path it names, as written (no
    `a/` or `b/` prefix); a `to` path is the source from here on. */
const moveHeader = (
	{ state }: At,
	[, side, token = ""]: RegExpExecArray,
): Step => {
	const path = unquoted(token);
	const source = side === "to" ? path : state.source;
	return { state: { ...state, source }, paths: [path] };
};

/** A `diff --git` header: a new file begins, its `b/` path the source. */
const gitHeader = (at: At): Step => {
	const [a = null, b = null] = gitTokens(at).map(pathOf);
	const paths = [...new Set([a, b].filter((p) => p !== null))];
	return { state: { ...START, source: b ?? a }, paths };
};

/** A `---` or `+++` header: the path it names; `+++` makes that path the source. */
const sideHeader = ({ state, text }: At): Step => {
	const path = pathOf(text.slice(4));
	if (path === null) return { state, paths: [] };
	const source = text.startsWith("+++ ") ? path : state.source;
	return { state: { ...state, source }, paths: [path] };
};

/** A line outside a hunk: a header, a hunk head, or a line that names nothing. */
const headerStep = (at: At): Step => {
	if (at.text.startsWith(GIT_HEADER)) return gitHeader(at);
	if (/^(?:---|\+\+\+) /.test(at.text)) return sideHeader(at);
	const move = MOVE.exec(at.text);
	if (move) return moveHeader(at, move);
	const hunk = HUNK.exec(at.text);
	const state = hunk
		? { ...at.state, old: Number(hunk[1] ?? 1), new: Number(hunk[2] ?? 1) }
		: at.state;
	return { state, paths: [] };
};

/** A hunk line: the old and new lines it uses up; null when it is no hunk line. */
const hunkState = ({ state, text }: At): State | null => {
	const mark = text[0];
	if (mark === " " || mark === undefined)
		return { ...state, old: state.old - 1, new: state.new - 1 };
	if (mark === "-") return { ...state, old: state.old - 1 };
	if (mark === "+") return { ...state, new: state.new - 1 };
	return mark === "\\" ? state : null;
};

const stepOf = (at: At): Step => {
	const inHunk = at.state.old > 0 || at.state.new > 0;
	const hunk = inHunk ? hunkState(at) : null;
	if (hunk !== null) return { state: hunk, paths: [] };
	return headerStep({ state: { ...at.state, old: 0, new: 0 }, text: at.text });
};

/** Every line of the patch `text`, with the file it is from and the paths it names. */
export const patchLines = (text: string): PatchLine[] => {
	let state = START;
	return text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line, i) => {
			const step = stepOf({ state, text: line });
			state = step.state;
			return {
				line: i + 1,
				text: line,
				source: state.source,
				paths: step.paths,
			};
		});
};
