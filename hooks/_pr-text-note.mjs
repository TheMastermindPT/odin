// _pr-text-note.mjs: what the outward-action hook adds to its question before
// `gh pr create|edit`: the findings of the last check of the text
// (skills/_shared/pr-text.mjs) by line and rule, or that the text was not checked, and why.
// It only informs: the developer may have meant a line, and answers the question.
//
// The check runs as a process of its own with a time limit: when a hook takes too long,
// Claude Code runs the command without any question.
//
// A body that `gh` makes itself (`--fill`, `--template`, `--web`) is never read: the note
// says so.
//
// Importable: prTextNote.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spelledPath } from "./_path-spelling.mjs";

const CHECK = fileURLToPath(
	new URL("../skills/_shared/pr-text.mjs", import.meta.url),
);
const CHECK_MS = 4_000;
const SHOWN = 10;

// Each option's long name, then its letter after any that take no value: `-F file`,
// `-Ffile`, `-dF=file`. Group 1 is a value joined to it.
const OPTIONS = [
	["file", /^(?:--body-file(?:=|$)|-[defw]*F=?)(.*)$/s],
	["body", /^(?:--body(?:=|$)|-[defw]*b=?)(.*)$/s],
	["title", /^(?:--title(?:=|$)|-[defw]*t=?)(.*)$/s],
];

/** The option `value` is, as `{ name, joined }`, or undefined. */
const optionOf = (value) =>
	OPTIONS.map(([name, pattern]) => ({
		name,
		joined: pattern.exec(value)?.[1],
	})).find(({ joined }) => joined !== undefined);

/** The words of the title and the body that the arguments `words` of the call give. */
const textsOf = (words) => {
	const texts = {};
	for (let k = 0; k < words.length; k++) {
		const option = optionOf(words[k].value);
		if (option === undefined) continue;
		const { name, joined } = option;
		texts[name] = joined ? { ...words[k], value: joined } : words[++k];
	}
	return texts;
};

const unchecked = (why, what = "text") =>
	` (the pull request ${what} was not checked: ${why}; answer no to look at it first)`;

/** Why the check cannot read a call's `given` words in the folder `dir`, or undefined. */
const unreadable = (texts, given, dir) =>
	[
		[given.some((word) => word.dynamic), "the title or the body is computed"],
		[texts.file?.value === "-", "the body comes from a pipe"],
		[dir === null, "the folder it runs in is not known"],
	].find(([holds]) => holds)?.[1];

/** The arguments of the check for `texts` in `dir`; without a file the body is piped. */
const argumentsFor = ({ file, title }, dir) => [
	`--body=${file ? resolve(dir, spelledPath(file.value)) : "-"}`,
	...(title ? [`--title=${title.value}`] : []),
];

const findingsNote = (stdout) => {
	const lines = stdout.trim().split(/\r?\n/);
	const more = lines.length - SHOWN;
	const rest = more > 0 ? ` and ${more} more` : "";
	const shown = lines.slice(0, SHOWN).join(", ");
	return ` (the pull request text holds ${shown}${rest}; answer no to change it)`;
};

const BROKEN = /^pr-text: broken: (.*)/;

const resultNote = ({ status, stdout, stderr, error }) => {
	if (status === 0) return "";
	// A crash of the check exits 1 too, with nothing on stdout.
	if (status === 1 && stdout !== "") return findingsNote(stdout);
	const why = BROKEN.exec(stderr ?? "")?.[1] ?? error?.code;
	return unchecked(why ?? "the check did not run");
};

/** The note on a body that `gh` makes itself (`--fill`, `--template`, `--web`, or its own
    questions): only a new pull request needs one. */
const bodyNote = ({ file, body }, creates) =>
	creates && !file && !body ? unchecked("the command gives none", "body") : "";

/** The note on the title and the body that `texts` gives, for a call run in `dir`. */
const givenNote = (texts, dir) => {
	const given = Object.values(texts).filter(Boolean);
	if (given.length === 0) return "";
	const why = unreadable(texts, given, dir);
	if (why !== undefined) return unchecked(why);
	const run = spawnSync(
		process.execPath,
		[CHECK, ...argumentsFor(texts, dir)],
		{
			cwd: dir,
			// The check calls an empty body broken; an empty or absent one is fine here.
			input: texts.body?.value.trim() || "(no body)",
			encoding: "utf-8",
			timeout: CHECK_MS,
			windowsHide: true,
		},
	);
	return resultNote(run);
};

/** The note on one call `{ words, dir, creates }`: its arguments, the folder it runs in
    (null when that is not known), and whether it opens a new pull request. */
const callNote = ({ words, dir, creates }) => {
	const texts = textsOf(words);
	return givenNote(texts, dir) + bodyNote(texts, creates);
};

/** What the question says about the text of the pull request calls that `callsOf()` finds
    in a command that holds one at least: none found means that it stands in a string of
    another command. Never throws: the question must be asked in any case. */
export const prTextNote = (callsOf) => {
	try {
		const calls = callsOf();
		if (calls.length === 1) return callNote(calls[0]);
		return unchecked(
			calls.length === 0
				? "the call is inside another command"
				: "the command holds several such calls",
		);
	} catch (error) {
		return unchecked(error?.code ?? "the check failed");
	}
};
