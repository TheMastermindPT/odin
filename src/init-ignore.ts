// init-ignore.ts: the git-ignore rule `odin init` writes, by profile, as pure text edits.
// Whether a file needs an edit, and whether the edit works, is git's call, never a line
// match here: init.ts runs each candidate through ignore-probe.ts.
//   solo   the exclude file git names (`git rev-parse --git-path info/exclude`): the line
//          `.odin/`, added at the end. `.gitignore` is never touched, so the rule holds
//          for this clone only.
//   team   the root `.gitignore`: `.odin/*`, then `!.odin/config.json`, then
//          `!.odin/config.schema.json`, then `!.odin/decisions/`, then
//          `!.odin/ratchets.json`, then `!.odin/rules/`, then `!.odin/lessons/`, so the
//          config, its schema, the standing decisions, the ratchet baselines, the ratchet
//          rules (with their selftests) and the Defect Memory lessons are shared and the
//          rest of `.odin/` is not.
//          A `.odin`, `.odin/`, `/.odin` or `/.odin/` line ignores the whole folder,
//          which no later negation can undo, so it is rewritten in place to `.odin/*`.
//          A negation already anywhere after the last `.odin/*` line is kept (a
//          hand-added `!.odin/decisions/` too); a missing one goes right after the line
//          before it in that order. With no `.odin` line, all of them go at the end. When
//          git still disagrees (a `.*` before, a `*.json` after), teamBlock appends
//          `!/.odin/`, `.odin/*` and every negation at the end instead.
//          A whole-folder line in the exclude file (the one solo wrote) beats all of them
//          in this clone, so it is removed (teamExclude) when git still ignores a shared
//          file. A wider line there (`.*`) is the user's own: it stays, and init names it.
//          The user's own ignore file for all repositories (core.excludesFile) is never
//          edited: teamBlock beats a whole-folder line in it.
// Every other line is kept as written, and an added line takes the file's own line
// ending (CRLF when the file has one). A line is compared with its trailing blanks
// removed, as git reads it.
//
// Importable: soloExclude, teamGitignore, teamBlock, teamExclude, wholeFolderLines,
// SOLO_NOTE, TEAM_NOTE.

export const SOLO_NOTE =
	"Solo: .odin/ is ignored for this clone only (all its worktrees), through .git/info/exclude. Teammates will not see this rule. Standing decisions under .odin/decisions/ stay local too.";
export const TEAM_NOTE =
	"Team: .odin/ is ignored through .gitignore, except .odin/config.json, its schema, the standing decisions under .odin/decisions/, the ratchet baselines in .odin/ratchets.json, the ratchet rules under .odin/rules/ and the Defect Memory lessons under .odin/lessons/, which are committed and shared with teammates.";

const SOLO_LINE = ".odin/";
const IGNORE_ALL = ".odin/*";
const WHOLE_FOLDER = new Set([".odin", ".odin/", "/.odin", "/.odin/"]);
const IGNORE_ALL_FORMS = new Set([IGNORE_ALL, "/.odin/*"]);
/** The negations team keeps, in order: each line as written, and its accepted forms. */
const KEPT = [
	"config.json",
	"config.schema.json",
	"decisions/",
	"ratchets.json",
	"rules/",
	"lessons/",
].map((name) => ({
	line: `!.odin/${name}`,
	forms: new Set([`!.odin/${name}`, `!/.odin/${name}`]),
}));

/** One line: its text and its own ending (`""` for a last line with none). */
type Line = { readonly text: string; readonly end: string };

const linesOf = (text: string): Line[] =>
	(text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((raw) => {
		const end = /\r?\n$/.exec(raw)?.[0] ?? "";
		return { text: raw.slice(0, raw.length - end.length), end };
	});

const textOf = (lines: readonly Line[]): string =>
	lines.map(({ text, end }) => `${text}${end}`).join("");

const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

const rule = (line: Line): string => line.text.trimEnd();

/** `lines` with `text` inserted at `at`, in `eol`; a last line with no ending gets one. */
const inserted = (
	lines: readonly Line[],
	at: number,
	text: string,
	eol: string,
): Line[] => {
	const out = lines.map((line, i) =>
		i === at - 1 && line.end === "" ? { ...line, end: eol } : line,
	);
	out.splice(at, 0, { text, end: eol });
	return out;
};

/** `text` (undefined: no file) with `added` at its end, one line each. */
const appended = (
	text: string | undefined,
	added: readonly string[],
): string => {
	const body = text ?? "";
	let lines = linesOf(body);
	for (const line of added)
		lines = inserted(lines, lines.length, line, eolOf(body));
	return textOf(lines);
};

/** The solo exclude file: `text` (undefined: no file) with `.odin/` at its end. */
export const soloExclude = (text: string | undefined): string =>
	appended(text, [SOLO_LINE]);

/** `text`'s lines with each whole-folder form rewritten in place to `.odin/*`. */
const rewritten = (text: string | undefined): Line[] =>
	linesOf(text ?? "").map((line) =>
		WHOLE_FOLDER.has(rule(line)) ? { ...line, text: IGNORE_ALL } : line,
	);

/** The team `.gitignore`: `text` (undefined: no file) holding `.odin/*`, then each
    negation in KEPT. A negation already anywhere after the last `.odin/*` line is kept
    where it is, never added twice. */
export const teamGitignore = (text: string | undefined): string => {
	const body = text ?? "";
	const eol = eolOf(body);
	let lines = rewritten(body);
	let start = lines.findLastIndex((line) => IGNORE_ALL_FORMS.has(rule(line)));
	if (start < 0) {
		lines = inserted(lines, lines.length, IGNORE_ALL, eol);
		start = lines.length - 1;
	}
	let last = start;
	for (const { line, forms } of KEPT) {
		const found = lines.findIndex(
			(each, i) => i > start && forms.has(rule(each)),
		);
		if (found >= 0) last = Math.max(last, found);
		else lines = inserted(lines, ++last, line, eol);
	}
	return textOf(lines);
};

/** The team `.gitignore` when a line elsewhere undoes the in-place edit (a `.*` before
    it, a `*.json` after it): the whole-folder forms rewritten in place, then the folder
    re-included and the team rule at the end, where it is the last match. A text that
    ends with that block already is kept, so a block that cannot help is added once. */
export const teamBlock = (text: string | undefined): string => {
	const block = ["!/.odin/", IGNORE_ALL, ...KEPT.map(({ line }) => line)];
	const lines = rewritten(text);
	const tail = lines.slice(-block.length).map(rule);
	return tail.join("\n") === block.join("\n")
		? textOf(lines)
		: appended(textOf(lines), block);
};

/** The team exclude file: `text` (undefined: no file) without its whole-folder lines. */
export const teamExclude = (text: string | undefined): string =>
	textOf(linesOf(text ?? "").filter((line) => !WHOLE_FOLDER.has(rule(line))));

/** The whole-folder lines of `text` (undefined: no file), which teamExclude removes. */
export const wholeFolderLines = (text: string | undefined): string[] =>
	linesOf(text ?? "")
		.map(rule)
		.filter((line) => WHOLE_FOLDER.has(line));
