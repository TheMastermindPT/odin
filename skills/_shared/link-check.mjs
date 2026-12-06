// link-check.mjs: the one link check for code that must never follow a symlink or a
// Windows junction (lstat reports both as a symbolic link). Used by the guidance seen-marks
// (hooks/_guidance-seen.mjs) and by `odin clean` (src/clean.ts).
//
// Importable: linkProblem. Pure Node built-ins.

import { lstatSync } from "node:fs";

/** Why `path` is a link (a symlink or, on Windows, a junction), or null when it is
    none or is not there. A path blocked by a file is not there: POSIX says ENOTDIR,
    Windows "no entry"; the write that follows then reports why it cannot write. */
export const linkProblem = (path) => {
	try {
		return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
			? `${path} is a link, never followed`
			: null;
	} catch (error) {
		if (error?.code === "ENOTDIR") return null;
		throw error;
	}
};
