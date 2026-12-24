// package-manager.ts: the package manager of a package, for the commands `odin init`
// proposes. The nearest folder that names one counts, from the package's own up to the
// repository's root; in each folder the `packageManager` field of package.json comes
// before the lockfile. npm when nothing names one.
//
// Importable: packageManager, addStart, PackageAt.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { manifestOf, textOf } from "./project-text.ts";

/** A package: the repository's `root` and the package's folder from there (the root when
    left out). */
export type PackageAt = { readonly root: string; readonly folder?: string };

type ManagerName = "npm" | "pnpm" | "yarn" | "bun";

/** The package manager one folder names; `major` null when only its lockfile does. */
type Named = {
	readonly name: ManagerName;
	readonly major: number | null;
	readonly at: string;
};

const LOCKFILES: readonly (readonly [string, ManagerName])[] = [
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lockb", "bun"],
	["bun.lock", "bun"],
	["package-lock.json", "npm"],
	["npm-shrinkwrap.json", "npm"],
];
const FIELD = /^(npm|pnpm|yarn|bun)@(\d+)/;

const namedIn = (at: string): Named | null => {
	const field = FIELD.exec(String(manifestOf({ root: at })?.packageManager));
	if (field)
		return { name: field[1] as ManagerName, major: Number(field[2]), at };
	const lock = LOCKFILES.find(([file]) => existsSync(join(at, file)));
	return lock === undefined ? null : { name: lock[1], major: null, at };
};

/** The folders from the package's own up to the root. */
const foldersUp = ({ root, folder = "" }: PackageAt): string[] => {
	const parts = folder.split("/").filter(Boolean);
	return [...parts, ""].map((_, i) =>
		join(root, ...parts.slice(0, parts.length - i)),
	);
};

const managerOf = (at: PackageAt): Named | null => {
	for (const folder of foldersUp(at)) {
		const named = namedIn(folder);
		if (named !== null) return named;
	}
	return null;
};

/** The name of the package manager of the package `at` (see the header). */
export const packageManager = (at: PackageAt): string =>
	managerOf(at)?.name ?? "npm";

/** True for Yarn 1: by its version, else because no file of a newer Yarn is there. */
const isYarn1 = ({ name, major, at }: Named): boolean => {
	if (name !== "yarn") return false;
	if (major !== null) return major === 1;
	const newer = /^__metadata:/m.test(textOf({ root: at }, "yarn.lock") ?? "");
	return !newer && !existsSync(join(at, ".yarnrc.yml"));
};

/** The option that lets `manager` add a package at a workspace's root, `""` when the
    folder `own` is no such root or needs none. */
const rootOption = (manager: Named, own: string): string => {
	if (manager.name === "pnpm")
		return existsSync(join(own, "pnpm-workspace.yaml")) ? " -w" : "";
	const isRoot = Boolean(manifestOf({ root: own })?.workspaces);
	return isRoot && isYarn1(manager) ? " -W" : "";
};

/** How the package `at` adds a development package (`pnpm add -D`), or null for npm. */
export const addStart = (at: PackageAt): string | null => {
	const manager = managerOf(at);
	if (manager === null || manager.name === "npm") return null;
	const own = join(at.root, at.folder ?? "");
	return `${manager.name} add${rootOption(manager, own)} -D`;
};
