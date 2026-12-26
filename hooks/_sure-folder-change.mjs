// _sure-folder-change.mjs: which directory changes of a command cannot fail, so the
// commit gate (approve-outward-actions.mjs) keeps no place where they did. After `;`
// a commit also runs when the `cd` before it failed; `cd <a folder that is there>;
// git commit` does not fail. Sure is a short list of exact forms, and anything else is
// judged in both places, as a `cd` that may fail:
//   - it surely runs: a top-level command after `;`, a newline or nothing, or after an
//     `&&` list of assignments, `export` and other sure changes only, in a command with
//     no background job (the shell itself does not move in one);
//   - only commands that touch no folder and leave `cd` as it is stand before it in the
//     whole command, substitutions included (HARMLESS, assignments, git reads, sure
//     changes), and none that makes Bash drop the rest of its line (STOPS_LINE);
//   - it has one literal target, read by the shell as the hook reads it, and no option
//     or redirection that can make it fail;
//   - the target is a folder that can be opened now (opensFolder).
// A `cd` function or CDPATH from the shell's own start files is not seen.
//
// Importable: markFirstChanges, hasSureTarget, opensFolder.

import { accessSync, constants, opendirSync } from "node:fs";
import { isPsNull } from "./_ps-paths.mjs";

const HARMLESS = {
	bash: new Set(
		"echo printf true : pwd ls cat head tail wc grep test [ export".split(" "),
	),
	ps: new Set(
		"echo write-output write-host pwd get-location ls dir get-childitem cat get-content".split(
			" ",
		),
	),
};
const GIT_READS = new Set(
	"status log diff show rev-parse ls-files describe blame".split(" "),
);
const GIT_EXACT_READS = new Set([
	"git branch --show-current",
	"git worktree list",
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// `set` options that change neither `cd` nor what runs.
const SAFE_SET = /^([-+][eux]*o?|pipefail|errexit|nounset|xtrace)$/;
// CDPATH, and the variables Bash refuses to set: that drops the rest of the line.
const UNSAFE_NAME = /CDPATH|^(?:E?UID|PPID|BASHOPTS|SHELLOPTS|BASH_VERSINFO)\b/;
// Expansions that may fail and so drop the rest of the line, where a commit on the next
// line still runs: arithmetic, and `${…}` with more than a name in it.
const STOPS_LINE = /\$\(\(|\$\[|\$\{(?!\w+\})/;
// More changes than this in one command stay unsure, so few folders are looked up.
const MAX_SURE = 16;

/** The literal text of a word, or null for a computed one or none. */
const literal = (word) => (word?.dynamic === false ? word.value : null);

/** A command name as the shell matches it (Bash minds the case), or null. */
const spelledName = (word, mode) =>
	mode === "ps" ? (literal(word)?.toLowerCase() ?? null) : literal(word);

/** Bash reads a quoted `"A=1"` as a command. */
const isAssignments = (words) => words.every((w) => ASSIGNMENT.test(w.raw));

const isSafeSet = ([first, ...options]) =>
	literal(first) === "set" && options.every((w) => SAFE_SET.test(literal(w)));

/** PowerShell `$x = 'text'`: a bare word there would be a command. */
const isTextAssignment = ([name, sign, text, ...more]) =>
	[
		name.dynamic,
		sign?.value === "=",
		text?.dynamic === false,
		/^\0*$/.test(text?.raw),
		more.length === 0,
	].every(Boolean);

/** `git <subcommand>` that only reads, with no option of git itself. */
const isGitRead = (words) =>
	literal(words[0]) === "git" &&
	(GIT_READS.has(literal(words[1])) ||
		GIT_EXACT_READS.has(words.map(literal).join(" ")));

const HARMLESS_FORMS = {
	bash: [isAssignments, isSafeSet, isGitRead],
	ps: [isTextAssignment, isGitRead],
};

const isHarmlessCommand = ([first], mode) =>
	HARMLESS[mode].has(spelledName(first, mode));

/** Does PowerShell read what follows as more arguments: the rest of the line after
    `--%`, or the next line after a comma at the end? */
const takesMore = (words, mode) =>
	mode === "ps" &&
	(words.some((w) => w.value === "--%") || words.at(-1)?.raw.endsWith(","));

/** Does `segment` touch no folder and leave `cd` as it is? A group or a fed input may
    hide what runs, or whether the next command does. */
function isHarmless({ words, group, stdinRedirect }, mode) {
	const hides = [
		group,
		stdinRedirect,
		words.length === 0,
		takesMore(words, mode),
	].some(Boolean);
	if (hides || words.some((w) => UNSAFE_NAME.test(w.value))) return false;
	return (
		isHarmlessCommand(words, mode) ||
		HARMLESS_FORMS[mode].some((isForm) => isForm(words))
	);
}

/** Bash `>/dev/null` and PowerShell `>$null`, which always open. */
const isDiscard = (word, mode) =>
	isPsNull(word, mode) || (mode === "bash" && word.value === "/dev/null");

/** Can a redirection stop the command before it runs? A copied descriptor other than
    1 and 2 may be closed. */
const mayNotOpen = ({ outputs, copiedFds, stdinRedirect }, mode) =>
	[
		stdinRedirect,
		outputs.some((w) => !isDiscard(w, mode)),
		copiedFds.some((fd) => !/^[12]$/.test(fd)),
	].some(Boolean);

/** A Bash assignment or `export NAME=…` of literal values, which always succeeds. */
const alwaysSucceeds = (segment) => {
	const { words } = segment;
	const values = words[0].value === "export" ? words.slice(1) : words;
	return (
		isAssignments(values) &&
		!words.some((w) => w.dynamic) &&
		!mayNotOpen(segment, "bash")
	);
};

/** The segments before the first expansion that may fail; none with a background job. */
function readableSegments(segments, command, mode) {
	if (segments.hasBackground) return [];
	const stop = mode === "bash" ? command.search(STOPS_LINE) : -1;
	return stop === -1 ? segments : segments.filter(({ end }) => end <= stop);
}

/** Marks (`firstChange`) the directory changes of `segments`, the whole `command`, that
    surely run with only harmless commands and other marked changes before them.
    `changers`: the names of the commands that change the directory. */
export function markFirstChanges(segments, { command, mode, changers }) {
	let runs = true;
	let left = MAX_SURE;
	for (const segment of readableSegments(segments, command, mode)) {
		if (changers.has(spelledName(segment.words[0], mode))) {
			if (!runs || left-- === 0) return;
			segment.firstChange = true;
		} else if (!isHarmless(segment, mode)) return;
		// A segment inside a substitution says nothing about what runs after it.
		if (segment.depth === 1) runs = nextRuns(segment, runs);
	}
}

/** Does the command after `segment` surely run, when `segment` itself does (`runs`)? */
function nextRuns(segment, runs) {
	if (segment.joiner === "seq") return true;
	const succeeds = segment.firstChange || alwaysSucceeds(segment);
	return segment.joiner === "and" && runs && succeeds;
}

// The options before the target, joined, by command; `pushd` takes none of `cd`'s.
const TARGET_OPTIONS = {
	bash: /^(cd( -[LP])*( --)?|pushd)$/,
	ps: /^\S+( -(path|literalpath))?$/i,
};
// A glob or list, which PowerShell reads in quotes too; an option; a home, stack or
// variable spelling; a named folder left again by `..`, which Bash wants to exist; and a
// drive with no slash after it.
const UNSURE_TARGET =
	/[*?[\]{},`]|^[~$%+-]|[^.\\/][\\/]+\.\.(?:[\\/]|$)|^[A-Za-z]:(?![\\/])/;
const FROM_HERE = /^\.{1,2}(?:[\\/]|$)/;
const FROM_ROOT = /^(?:\/|[A-Za-z]:)/;

/** On Windows only Git Bash's `/c/...` is sure among the paths that start with a slash:
    its `/tmp` and `/usr` are elsewhere, and PowerShell reads `/c` as a folder name. */
const isOtherRoot = (path, mode) =>
	process.platform === "win32" &&
	/^[\\/]/.test(path) &&
	!(mode === "bash" && /^\/[A-Za-z]\//.test(path));

/** May the shell look for `path` in the folders of the session's CDPATH? */
const searchesCdpath = (path, mode) =>
	mode === "bash" &&
	Boolean(process.env.CDPATH) &&
	![FROM_HERE, FROM_ROOT].some((start) => start.test(path));

/** Can nothing but a missing folder make the directory change `segment` fail? */
export function hasSureTarget(segment, mode) {
	const before = segment.words.slice(0, -1).map(literal);
	const target = segment.words.at(-1);
	if (target.dynamic || !TARGET_OPTIONS[mode].test(before.join(" ")))
		return false;
	return ![
		mayNotOpen(segment, mode),
		UNSURE_TARGET.test(target.value),
		isOtherRoot(target.value, mode),
		searchesCdpath(target.value, mode),
	].some(Boolean);
}

/** Is `dir` a folder that can be opened and entered now? */
export function opensFolder(dir) {
	try {
		opendirSync(dir).closeSync();
		accessSync(dir, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
