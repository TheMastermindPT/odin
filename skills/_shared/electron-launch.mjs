// electron-launch.mjs: what the text of a Playwright test says of the Electron app it
// launches (odin#131): that it does, so its windows open on the desktop of whoever runs it,
// and that the app file is not in the clean copy a re-proof runs in, because git ignores it
// and nothing built it there. No code is run, and what cannot be told says nothing: the
// failed launch is then read out of the report (playwright-report.mjs).
//
// Importable: electronFile, filesFrom, isPlaywright, opensWindows, beforeLaunch, BUILD_FIRST.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
	arrayAt,
	codeOf,
	configsIn,
	withoutComments,
} from "./playwright-configs.mjs";

const LOCAL_IMPORT = /\b(?:from|import|require)\s*\(?\s*(['"])(\.[^'"\n]+)\1/g;
const ENDINGS = ["", ".ts", ".js", ".mts", ".mjs", "/index.ts", "/index.js"];

const slashed = (path) => path.replace(/\\/g, "/");
const statOf = (path) => statSync(path, { throwIfNoEntry: false });
const textOf = (file) =>
	statOf(file)?.isFile() ? readFileSync(file, "utf-8") : "";

/** The file the relative import `spec` of the file `from` names, or undefined; a `.js` name
    may stand for a TypeScript file. */
const importedFile = (from, spec) => {
	const at = resolve(dirname(from), spec);
	return [at, at.replace(/js$/, "ts")]
		.flatMap((path) => ENDINGS.map((ending) => path + ending))
		.find((path) => statOf(path)?.isFile());
};

/** The file `first` and those it imports by a relative path, in turn, each as
    `{ file, source }`. */
export function* filesFrom(first) {
	const files = new Set([first]);
	for (const file of files) {
		const source = textOf(file);
		yield { file, source };
		for (const [, , spec] of withoutComments(source).matchAll(LOCAL_IMPORT))
			files.add(importedFile(file, spec) ?? file);
	}
}

/** The file that launches Electron for the test at `path` of the folder `root`: its own or
    one it imports (filesFrom); from `root`, or undefined. */
export const electronFile = (root, path) => {
	for (const { file, source } of filesFrom(join(root, path)))
		if (/\b_electron\b/.test(codeOf(source)))
			return slashed(relative(root, file));
	return undefined;
};

/** What to say before the test at `path` runs when `file` launches its app. */
export const opensWindows = (path, file) =>
	`${path} launches an Electron app${file === path ? "" : ` (in ${file})`}: its windows open on this desktop, on the base and again on the commit`;

const STRING = /(['"`])([^'"`\\$\n]*)\1/g;
const HERE = /^(?:__dirname|import\.meta\.dirname)$/;
const PATH_WORD =
	/^(?:__dirname|import\.meta\.dirname|process\.cwd|(?:path\.)?(?:join|resolve))$/;

/** The absolute paths the code `source` of `file` launches Electron with, run from `cwd`:
    the first of `args` that is no flag, as a string, a `path.join(…)` of strings, or a
    constant that is one. Any other is left out. */
const launchedIn = (source, file, cwd) => {
	const code = withoutComments(source);
	return [...code.matchAll(/\.launch\s*\(\s*\{[^}]*?\bargs\s*:\s*\[/g)].flatMap(
		(m) => {
			const args = arrayAt(code, m.index + m[0].length - 1)?.elements ?? [];
			const app = args.find((arg) => !/^['"`]-/.test(arg)) ?? "?";
			const held = /^[\w$]+$/.test(app)
				? new RegExp(`\\bconst ${app.replaceAll("$", "\\$")}\\s*=([^;]*);`)
				: null;
			const path = held === null ? app : (held.exec(code)?.[1] ?? "?");
			const words = path.replace(STRING, "").match(/[^\s(),]+/g) ?? [];
			const options = arrayAt(code, code.indexOf("{", m.index))?.elements ?? [];
			const isOwnFolder = options.some((option) => /^cwd\b/.test(option));
			if (isOwnFolder || !words.every((word) => PATH_WORD.test(word)))
				return [];
			const from = words.some((word) => HERE.test(word)) ? dirname(file) : cwd;
			return [resolve(from, ...[...path.matchAll(STRING)].map((s) => s[2]))];
		},
	);
};

/** True when Electron finds an app at `path`; a folder's is the `main` of its package.json. */
const isThere = (path) => {
	if (!statOf(path)?.isDirectory())
		return ["", ".js", ".json"].some((ending) => existsSync(path + ending));
	return existsSync(join(path, mainOf(path)));
};
const mainOf = (folder) =>
	/"main"\s*:\s*"([^"]+)"/.exec(textOf(join(folder, "package.json")))?.[1] ??
	"index.js";

/** Playwright started as it is, with no build in front (`sh -c '<build> && …'`). */
const IS_PLAYWRIGHT = /(?:^|\/)@?playwright(?:\/test)?(?:\/cli\.js|\.cmd)?$/;
export const isPlaywright = (word) => IS_PLAYWRIGHT.test(slashed(word));
/** Code that may make the app itself: a config's set-up, or a program the test starts. */
const MAY_BUILD =
	/\b(?:globalSetup|webServer|dependencies|(?:exec|spawn|fork)\w*)\b/;

/** The app file (from `scratch`) the test `test`, whose app the file `launcher` launches,
    needs and the clean copy `scratch` lacks because git ignores it in the repository `top`;
    undefined for none, or when the run with the command `words` may build it. */
const unbuiltApp = ({ top, scratch, runDir, words }, test, launcher) => {
	const file = join(scratch, launcher);
	const configs = configsIn(runDir, "").map((name) => join(runDir, name));
	const sources = [join(scratch, test), file, ...configs].map(textOf);
	const isPlain = words.slice(0, 2).some(isPlaywright);
	if (!isPlain || sources.some((s) => MAY_BUILD.test(codeOf(s))))
		return undefined;
	const isIgnored = (app) =>
		spawnSync("git", ["check-ignore", "-q", "--", app], { cwd: top }).status ===
		0;
	return launchedIn(textOf(file), file, runDir)
		.filter((app) => !isThere(app))
		.map((app) => (statOf(app) ? join(app, mainOf(app)) : app))
		.map((app) => slashed(relative(scratch, app)))
		.find((app) => !app.startsWith("..") && isIgnored(app));
};

/** The way on for a test whose app did not start. */
export const BUILD_FIRST =
	"when it runs from a build, give the command one for its clean copy (-- sh -c '<build> && <runner> \"$@\"' sh {tests}); else the developer decides with odin accept --unproven";

/** Before the command `words` runs `tests` (paths from the run folder `runDir` of the clean
    copy `scratch` of the repository `top`): throws when one launches an app file the copy
    lacks, else says on stderr which ones open windows. */
export const beforeLaunch = ({ tests, ...run }) => {
	const launching = tests
		.map((path) => slashed(relative(run.scratch, resolve(run.runDir, path))))
		.map((test) => ({ test, file: electronFile(run.scratch, test) }))
		.filter(({ file }) => file !== undefined);
	for (const { test, file } of launching) {
		const app = unbuiltApp(run, test, file);
		if (app !== undefined)
			throw new Error(
				`cannot be proved here: ${test} launches ${app}, which git ignores, so the clean copy has none and nothing was launched; ${BUILD_FIRST}`,
			);
	}
	for (const { test, file } of launching)
		process.stderr.write(`reprove-red: ${opensWindows(test, file)}\n`);
};
