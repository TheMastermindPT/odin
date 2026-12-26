// home-path.mjs — the one owner of what a path into a person's home folder looks like:
// `C:\Users\<name>`, `C:/Users/<name>`, `/c/Users/<name>`, `/Users/<name>`,
// `/home/<name>`. NEUTRAL holds the names fixtures and CI use (dev, runneradmin,
// RUNNER~1, …), which name no one. Two more spellings name no one, each only as the
// whole of what it is, so that no real home hides behind it:
//   dots       `C:/Users/...` at the end of the path: with a folder after them, that
//              folder may be the person's
//   runner     `/home/runner` and `/Users/runner`, the CI account, in lower case and never
//              after a drive, where `Runner` may be a person's first name
// tests/no-personal-paths.test.mjs checks the repository with it and `odin scan` reports
// a hit as its personal-path rule.
//
// Importable: personalPaths, hasPersonalPath.

/** The neutral home-folder names, lower case. */
const NEUTRAL = new Set(["dev", "runneradmin", "runner~1", "user", "me", "x"]);

/** A home-folder path; group 1 is the folder's name. Global: use matchAll. */
const HOME_PATH =
	/(?:\b[A-Za-z]:[\\/]{1,2}|\/[a-z]\/|(?<![\w.])\/)(?:Users|home)[\\/]{1,2}([^\\/\s"'`<>$*{}(),;…]+)/gi;

// Dots alone, and what follows them when the path goes on into a folder.
const DOTS = /^\.+$/;
const GOES_ON = /^[\\/]+[^\\/\s"'`<>$*{}(),;…]/;

// The CI account's home, with the punctuation that may end a sentence there, and what
// follows it when that is no end: a folder after the punctuation, a longer name, or a way
// up again that may lead into another home.
const CI_HOME = /^\/(?:Users|home)\/runner(?<end>[.:!?]?)$/;
const LONGER_NAME = /^ [^\s\\/]+[\\/]/;
const GOES_UP = /^[\\/]\S*?(?<=[\\/])\.\.(?:[\\/]|$)/;

const isCiHome = (path, after) => {
	const match = CI_HOME.exec(path);
	if (match === null) return false;
	if (LONGER_NAME.test(after) || GOES_UP.test(after)) return false;
	return match.groups.end === "" || !GOES_ON.test(after);
};

/** Does the match of HOME_PATH name no one? What follows it in the line decides too. */
const isNeutral = ({ 0: path, 1: name, index, input }) => {
	if (NEUTRAL.has(name.toLowerCase())) return true;
	const after = input.slice(index + path.length);
	return DOTS.test(name) ? !GOES_ON.test(after) : isCiHome(path, after);
};

/** The home-folder paths in `line` whose name is not neutral, as written there. */
export const personalPaths = (line) =>
	[...line.matchAll(HOME_PATH)]
		.filter((m) => !isNeutral(m))
		.map(([path]) => path);

/** True when `line` names a home folder whose name is not neutral. */
export const hasPersonalPath = (line) => personalPaths(line).length > 0;
