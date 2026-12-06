// tests/helpers/dangling-link.mjs — a link to a target that does not exist, for the
// tests that a dangling `.odin/config.json` is broken, never zero-config.

import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

/** Makes `path` a link to a missing target: a junction on Windows (it needs no
    privilege there; Node ignores the type elsewhere and makes a symlink). Returns
    undefined, or why no link can be made here, for the caller to skip with. */
export const danglingLink = (path) => {
	mkdirSync(dirname(path), { recursive: true });
	try {
		symlinkSync(join(dirname(path), "missing-target"), path, "junction");
		return undefined;
	} catch (error) {
		if (error?.code === "EPERM" || error?.code === "EACCES")
			return `unavailable: cannot create a link here (${error.code})`;
		throw error;
	}
};
