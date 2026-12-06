// link-check.mjs: the one link check for code that must never follow a symlink or a
// Windows junction (lstat reports both as a symbolic link). Used by the guidance seen-marks
// (hooks/_guidance-seen.mjs), by `odin clean` (src/clean.ts), and through refuseLinks by
// `odin ratchet --selftest` (src/ratchet-selftest.ts) and `odin lessons`.
//
// Importable: linkProblem, refuseLinks. Pure Node built-ins.

import { lstatSync } from "node:fs";
import { join } from "node:path";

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

/** Throws an Error (linkProblem's message) when a folder on the way from `root` to the
    `/`-separated repo-relative `path`, or the path itself, is a link. */
export const refuseLinks = (root, path) => {
	const parts = path.split("/");
	parts.forEach((_, i) => {
		const problem = linkProblem(join(root, ...parts.slice(0, i + 1)));
		if (problem !== null) throw new Error(problem);
	});
};
