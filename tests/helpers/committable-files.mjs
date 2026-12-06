// committable-files.mjs: the files git would commit under a root, for the leak-guard
// tests (no-personal-paths, no-private-terms): one owner of the scan's scope.

import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

/** The repository-relative paths git would commit under `root`: tracked files plus
    untracked, non-ignored ones, deduped, keeping only regular files on disk. */
export const committableFiles = (root) => {
	const list = (...extra) =>
		execFileSync("git", ["ls-files", ...extra, "-z"], {
			cwd: root,
			encoding: "utf-8",
		}).split("\0");
	const paths = new Set([...list(), ...list("--others", "--exclude-standard")]);
	return [...paths].filter(
		(path) =>
			path && statSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
	);
};
