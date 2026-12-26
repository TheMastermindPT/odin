// home-path.mjs — the one owner of what a path into a person's home folder looks like:
// `C:\Users\<name>`, `C:/Users/<name>`, `/c/Users/<name>`, `/Users/<name>`,
// `/home/<name>`. NEUTRAL holds the names fixtures and CI use (dev, runneradmin,
// RUNNER~1, …), which name no one. tests/no-personal-paths.test.mjs checks the
// repository with it and `odin scan` reports a hit as its personal-path rule.
//
// Importable: HOME_PATH, isNeutral, hasPersonalPath.

/** The neutral home-folder names, lower case. */
const NEUTRAL = new Set([
	"dev",
	"runner",
	"runneradmin",
	"runner~1",
	"user",
	"me",
	"x",
]);

/** A home-folder path; group 1 is the folder's name. Global: use matchAll. */
export const HOME_PATH =
	/(?:\b[A-Za-z]:[\\/]{1,2}|\/[a-z]\/|(?<![\w.])\/)(?:Users|home)[\\/]{1,2}([^\\/\s"'`<>$*{}(),;…]+)/gi;

/** Does the folder name `name` stand for no one? The punctuation that ends a sentence is
    no part of it, so dots alone (`/home/...`) are no name at all. */
export const isNeutral = (name) => {
	const bare = name.replace(/[.:!?]+$/, "").toLowerCase();
	return bare === "" || NEUTRAL.has(bare);
};

/** True when `line` names a home folder whose name is not neutral. */
export const hasPersonalPath = (line) =>
	[...line.matchAll(HOME_PATH)].some(([, name]) => !isNeutral(name));
