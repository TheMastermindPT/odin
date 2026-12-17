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
// Importable: spelledPath, hasVariable, spelledVariableWord.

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
    has none. */
export function spelledPath(word) {
	for (const [pattern, folder] of LEADING_VARIABLES) {
		const match = pattern.exec(word);
		if (match) return folder() + word.slice(match[0].length);
	}
	const tilde = TILDE_USER.exec(word);
	if (tilde) {
		const user = tilde[1];
		const folder = user === "" ? homedir() : join(dirname(homedir()), user);
		return folder + word.slice(tilde[0].length);
	}
	if (process.platform === "win32")
		return word.replace(DRIVE_PATH, (_, drive) => `${drive.toUpperCase()}:`);
	return word;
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
