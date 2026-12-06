// tests/helpers/clean-fixtures.mjs: fixtures shared by the `odin clean` tests
// (odin-clean, odin-clean-apply): a temp git repository, an injected temp root and
// clock, aged folders (utimesSync) and links. Nothing here touches the real temporary
// folder's existing contents.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { TEMP_PREFIX } from "../../skills/_shared/odin-temp.mjs";
import { initRepo, temps } from "./status.mjs";

const HOUR = 3600_000;
export const NOW = Date.now();
export const SESSION = "0123456789abcdef0123456789abcdef";

/** Sets the mtime of `path` and of its direct children to `hours` before NOW. */
export const age = (path, hours) => {
	const when = new Date(NOW - hours * HOUR);
	if (!existsSync(path)) return path;
	try {
		for (const name of readdirSync(path))
			utimesSync(join(path, name), when, when);
	} catch {
		// A file has no children.
	}
	utimesSync(path, when, when);
	return path;
};

/** A folder at `path` holding one file, aged `hours`. */
export const folder = (path, hours) => {
	mkdirSync(path, { recursive: true });
	writeFileSync(join(path, "f.txt"), "x");
	return age(path, hours);
};

/** A link at `path` to the folder `target`: a junction on Windows. Skips when the OS
    refuses (EPERM). */
export const link = (ctx, target, path) => {
	try {
		symlinkSync(target, path, "junction");
	} catch (error) {
		if (error?.code === "EPERM" || error?.code === "EACCES")
			ctx.skip(`cannot create a link here (${error.code})`);
		throw error;
	}
	return path;
};

/** A temp-folder factory for one test file: `setup` makes a repository, its git common
    dir's `odin` folder path, a temp root and the injected place (`at`); `clean` removes
    them (call it in afterEach). */
export const cleanFixtures = (prefix) => {
	const { temp, clean } = temps(prefix);
	const setup = () => {
		const base = temp();
		const top = initRepo(`${base}/repo`);
		const tempRoot = `${base}/tmp`;
		mkdirSync(tempRoot);
		return {
			base,
			top,
			odin: `${top}/.git/odin`,
			tempRoot,
			at: { cwd: top, tempRoot, now: () => NOW },
		};
	};
	return { temp, clean, setup };
};

export const paths = (list) => list.map((entry) => entry.path).sort();

/** One old item of every kind; returns their paths. */
export const oldClutter = ({ odin, tempRoot }) => [
	folder(`${odin}/cross/run1-aaaaaaaa`, 30),
	folder(`${odin}/evidence/run2-bbbbbbbb`, 30),
	folder(`${odin}/guidance-seen/${SESSION}`, 30),
	...[...Object.values(TEMP_PREFIX), "odin-branch-notes"].map((prefix) =>
		folder(`${tempRoot}/${prefix}${prefix.endsWith("-") ? "x1" : ""}`, 30),
	),
];
