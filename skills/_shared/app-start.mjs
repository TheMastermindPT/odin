// app-start.mjs: the note `odin preflight` adds to the re-proof line of a Playwright test
// that starts an app. The line runs in a clean copy where nothing was built, so a test
// that needs a built app cannot go red there for the right reason. Whether the app does
// run from a build is not something its files say reliably (a dev server needs none), so
// the note says what is known, "if", and shows the same line with a place for the build.
//
// An app is started when the test's Playwright config has a `webServer`, or when the test
// file, or one it imports by a relative path, uses `_electron`, both read as text outside
// comments and strings.
//
// Importable: appStartNotes. Pure Node built-ins.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { electronFile, opensWindows } from "./electron-launch.mjs";
import { codeOf, configsIn, isDefaultName } from "./playwright-configs.mjs";
import { runnerFor } from "./runners.mjs";
import { shellLine, shellWord } from "./shell-word.mjs";

const TESTS = "{tests}";

/** True when the code of the file `path` (from `root`) matches `name`; false for a file
    that cannot be read. */
const uses = (root, path, name) => {
	try {
		return name.test(codeOf(readFileSync(join(root, path), "utf-8")));
	} catch {
		return false;
	}
};

/** The Playwright config of `place` (runnerFor), from the root; undefined when none is
    there. */
const configAt = (root, { folder, config }) => {
	const name = config ?? configsIn(root, folder).find(isDefaultName);
	if (name === undefined) return undefined;
	return folder ? `${folder}/${name}` : name;
};

/** What starts an app for the test at `path`, in words; undefined when nothing seen does. */
const starterOf = (root, path, config) => {
	const place = runnerFor(root, path, { config });
	if (place.runner !== "playwright") return undefined;
	const file = configAt(root, place);
	if (file !== undefined && uses(root, file, /\bwebServer\b/))
		return `${file} starts an app (webServer)`;
	const launcher = electronFile(root, path);
	return launcher === undefined
		? undefined
		: `${launcher} starts an app (_electron)`;
};

/** The words of `tail` (runnerTail) as a shell line with a place for a build in front of
    the runner. */
const withBuild = (tail) => {
	const at = tail.indexOf("--");
	const runner = tail.slice(at + 1).filter((word) => word !== TESTS);
	const script = `<build> && ${shellLine(runner)} "$@"`;
	return `${shellLine(tail.slice(0, at + 1))} sh -c ${shellWord(script)} sh ${TESTS}`;
};

/** One note per test of `paths` that starts an app, for the re-proof line ending in
    `tail`, and one that its windows open for an Electron app (electron-launch.mjs); `repo` is the repository root and its checked .odin/config.json. */
export const appStartNotes = ({ root, config }, paths, tail) =>
	paths.flatMap((path) => {
		const starter = starterOf(root, path, config);
		if (starter === undefined) return [];
		const launcher = electronFile(root, path);
		return [
			...(launcher === undefined ? [] : [opensWindows(path, launcher)]),
			`the reprove line for ${path} builds nothing in its clean copy, and ${starter}. If that app runs from a build, replace everything from \`${tail[0]}\` on with: ${withBuild(tail)}. Start the build tool with node, not with the package manager, which may install through the links, and add --link <folder>/node_modules for each other package the build bundles`,
		];
	});
