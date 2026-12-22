// _path-spelling.mjs — the one reading of how a shell word spells a path, shared by
// the secret-read guard (guard-secret-reads.mjs) and the write guard
// (approve-outward-actions.mjs, _git-folder.mjs). Pure string work on the
// environment: no file system.
//
//   home folder   `~`, `~<user>` (a sibling of the home folder), `$HOME`, `${HOME}`,
//                 `$USERPROFILE`, `$env:HOME`, `$env:USERPROFILE`, `${env:...}`,
//                 `%HOME%`, `%USERPROFILE%`
//   app data      `$APPDATA`, `${APPDATA}`, `$env:APPDATA`, `%APPDATA%` (the
//                 environment's APPDATA, else `<home>/AppData/Roaming`)
//   drives        on Windows, Git Bash's `/c/...` and WSL's `/mnt/c/...`
//
// Only a leading spelling is read; a path that still holds a variable after it
// is `unexpanded` (hasVariable), and its callers judge it by name alone.
//
// spelledVariableWord reads a hook tokenizer word whose only dynamic part is such a
// leading variable (`$HOME/.gitconfig`, `$env:USERPROFILE\.gitconfig`).
//
// startsInFolderOf reads a Bash word led by one variable (`$NAME/x`, `${NAME}/x`)
// as a path below that variable's folder.
//
// Importable: spelledPath, hasVariable, spelledVariableWord, startsInFolderOf.

import { homedir } from "node:os";
import { dirname, join } from "node:path";

const appData = () =>
	process.env.APPDATA || join(homedir(), "AppData", "Roaming");

// A leading variable and the folder it names; names compare in any case.
const LEADING_VARIABLES = [
	[
		/^(?:\$\{?(?:env:)?(?:home|userprofile)\}?|%(?:home|userprofile)%)(?=$|[\\/])/i,
		homedir,
	],
	[/^(?:\$\{?(?:env:)?appdata\}?|%appdata%)(?=$|[\\/])/i, appData],
];
const TILDE_USER = /^~([^\\/]*)(?=$|[\\/])/;
const DRIVE_PATH = /^(?:\/mnt)?\/([a-zA-Z])(?=$|\/)/;

/** `word` with a leading home, app-data or user spelling (and, on Windows, a
    Git Bash or WSL drive) read as the folder it names; the word itself when it
    has none. After a spelling, a backslash separates folders on every system
    (PowerShell reads `$env:APPDATA\x` so on Linux and macOS too). `platform` is
    for tests. */
export function spelledPath(word, platform = process.platform) {
	const lead = leadingFolder(word);
	if (lead !== null)
		return lead.folder + word.slice(lead.length).replaceAll("\\", "/");
	if (platform === "win32")
		return word.replace(DRIVE_PATH, (_, drive) => `${drive.toUpperCase()}:`);
	return word;
}

/** `{ folder, length }` of a leading home, app-data or `~user` spelling, or null. */
function leadingFolder(word) {
	for (const [pattern, folder] of LEADING_VARIABLES) {
		const match = pattern.exec(word);
		if (match) return { folder: folder(), length: match[0].length };
	}
	const tilde = TILDE_USER.exec(word);
	if (tilde === null) return null;
	const user = tilde[1];
	const folder = user === "" ? homedir() : join(dirname(homedir()), user);
	return { folder, length: tilde[0].length };
}

/** Does a path still hold a shell or environment variable? */
export const hasVariable = (path) => /\$|%[A-Za-z_]\w*%/.test(path);

/** Is the only dynamic part of a tokenizer word one variable at its start? */
const startsWithOneVariable = (word) =>
	word.vars?.length === 1 &&
	word.dynamicParts === 2 &&
	word.dynamicAt?.join() === "0,0";

/** The path a tokenizer word names when its only dynamic part is a leading home
    or app-data variable; null for any other. */
export function spelledVariableWord(word) {
	if (!startsWithOneVariable(word)) return null;
	const variable = `\${${word.vars[0]}}`;
	const folder = spelledPath(variable);
	return folder === variable ? null : folder + word.value;
}

/** Is a Bash `${NAME}` (no operator) the only dynamic part of a tokenizer word, at
    its start? */
const startsWithOneBracedName = (word) =>
	word.vars === undefined &&
	word.bracedNames?.length === 1 &&
	word.dynamicParts === 1 &&
	word.dynamicAt?.join() === "0";

/** The one variable a tokenizer word starts with, `$NAME` or `${NAME}`, when it
    is the word's only dynamic part; else null. */
function leadingName(word) {
	if (word.bracedNames === undefined && startsWithOneVariable(word))
		return word.vars[0];
	return startsWithOneBracedName(word) ? word.bracedNames[0] : null;
}

/** Does a tokenizer word name a path below the folder of one of `names`: its only
    dynamic part a leading variable of `names`, a `/` after it, and no `..` part
    to climb out? */
export function startsInFolderOf(word, names) {
	const name = leadingName(word);
	return (
		name !== null &&
		names.has(name) &&
		word.value.startsWith("/") &&
		!word.value.split("/").includes("..")
	);
}
