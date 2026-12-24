// tool-folders.ts: the folders of a repository whose own node_modules/.bin may hold a
// project tool: the root, every folder with a package.json and every folder a test runner
// runs from. A monorepo, or an app in web/, installs its tools there and not at the root.
//
// Installed packages (a node_modules folder git happens to list) and fixture folders are
// left out: their files are not this project's.
//
// Importable: isOwn, packageFolders, toolFolders.

import type { OdinConfig } from "../skills/_shared/odin-config.mjs";
import { detectRunners } from "../skills/_shared/runners.mjs";
import { isFixtureOrMock } from "../skills/_shared/source-vocab.mjs";

/** True for a path of the project itself (see the header). */
export const isOwn = (path: string): boolean =>
	!isFixtureOrMock(path) && !/(^|\/)node_modules(\/|$)/.test(path);

const parentOf = (path: string): string =>
	path.split("/").slice(0, -1).join("/");

const depthOf = (folder: string): number =>
	folder === "" ? 0 : folder.split("/").length;

/** `folders` once each, the nearest to the root first, then by name. */
const inOrder = (folders: readonly string[]): string[] =>
	[...new Set(folders)].sort(
		(a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : 1),
	);

/** The folders of the project's own package.json files in `paths` (from the root, `""`
    for the root), the nearest to the root first. */
export const packageFolders = (paths: readonly string[]): string[] =>
	inOrder(
		paths
			.filter((path) => /(^|\/)package\.json$/.test(path) && isOwn(path))
			.map(parentOf),
	);

/** Where a project tool may be installed in the repository at `root` with the files
    `paths`: the root first, then the folders above (see the header). */
export const toolFolders = (
	root: string,
	paths: readonly string[],
	config?: OdinConfig,
): string[] => {
	const runners = detectRunners(root, paths, config ? { config } : {});
	return inOrder([
		"",
		...packageFolders(paths),
		...runners.map((runner) => runner.root).filter(isOwn),
	]);
};
