// _sure-folder-change.mjs: which directory changes of a command cannot fail, so the
// commit gate (approve-outward-actions.mjs) keeps no place where they did. After `;`
// a commit also runs when the `cd` before it failed; `cd <a folder that is there>;
// git commit` does not fail. A change is sure when all of this holds:
//   - it surely runs: a top-level command after `;`, a newline or nothing, or after an
//     `&&` list of assignments, `export` and other sure changes only;
//   - only commands that touch no folder and leave `cd` as it is stand before it in the
//     whole command, substitutions included (HARMLESS, assignments, sure changes);
//   - it has one literal target, read by the shell as the hook reads it, and no option
//     or redirection that can make it fail;
//   - the target is a folder that can be opened now (opensFolder).
// Any doubt keeps the change unsure: the caller then judges both places, as for a `cd`
// that may fail. A `cd` function or CDPATH from the shell's own start files is not seen.
//
// Importable: markFirstChanges, hasSureTarget, opensFolder.

import { accessSync, constants, opendirSync } from "node:fs";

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
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// `set` options that change neither `cd` nor what runs.
const SAFE_SET = /^([-+][eux]*o?|pipefail|errexit|nounset|xtrace)$/;
const CHANGES_CD = /CDPATH/i;
// More changes than this in one command stay unsure, so few folders are looked up.
const MAX_SURE = 16;

const isAssignments = (words) => words.every((w) => ASSIGNMENT.test(w.value));

const isSafeSet = ([first, ...options]) =>
	first.value === "set" && options.every((w) => SAFE_SET.test(w.value));

/** PowerShell `$x = 'text'`: a bare word there would be a command. */
const isTextAssignment = ([name, sign, text, ...more]) =>
	[
		name.dynamic,
		sign?.value === "=",
		text?.dynamic === false,
		/^\0*$/.test(text?.raw),
		more.length === 0,
	].every(Boolean);

const HARMLESS_FORMS = {
	bash: [isAssignments, isSafeSet],
	ps: [isTextAssignment],
};

const isHarmlessCommand = ([{ dynamic, value }], mode) =>
	!dynamic && HARMLESS[mode].has(value.toLowerCase());

/** Does `segment` touch no folder and leave `cd` as it is? A group or a fed input may
    hide what runs, or whether the next command does. */
function isHarmless({ words, group, stdinRedirect }, mode) {
	const hides = [group, stdinRedirect, words.length === 0].some(Boolean);
	if (hides || words.some((w) => CHANGES_CD.test(w.value))) return false;
	return (
		isHarmlessCommand(words, mode) ||
		HARMLESS_FORMS[mode].some((isForm) => isForm(words))
	);
}

/** An assignment or `export NAME=…` of literal values, which always succeeds. */
const alwaysSucceeds = ({ words }) => {
	const values = words[0].value === "export" ? words.slice(1) : words;
	return isAssignments(values) && !words.some((w) => w.dynamic);
};

/** Marks (`firstChange`) the directory changes of `segments`, a whole command, that
    surely run with only harmless commands and other marked changes before them.
    `isChange` tells a command name that changes the directory. */
export function markFirstChanges(segments, mode, isChange) {
	let runs = true;
	let left = MAX_SURE;
	for (const segment of segments) {
		if (isChange(segment.words[0]?.value.toLowerCase())) {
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

const TARGET_OPTIONS = {
	bash: /^(--|-[LP])$/,
	ps: /^-(path|literalpath)$/i,
};
// A glob or list, which PowerShell reads in quotes too; a home, stack or variable
// spelling; a named folder left again by `..`, which Bash wants to exist; and a drive
// with no slash after it.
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

/** Can a redirection stop the command before it runs? */
const mayNotOpen = ({ outputs, stdinRedirect }, mode) =>
	stdinRedirect ||
	outputs.some((w) => mode !== "bash" || w.value !== "/dev/null");

/** Can nothing but a missing folder make the directory change `segment` fail? */
export function hasSureTarget(segment, mode) {
	const [target, ...more] = segment.words
		.slice(1)
		.filter((w) => !TARGET_OPTIONS[mode].test(w.value));
	if (target?.dynamic !== false || more.length > 0) return false;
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
