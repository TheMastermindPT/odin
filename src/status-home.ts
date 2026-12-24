// status-home.ts — where `odin status` reads `.odin/` from (W3c S3). Home is the
// worktree's own top folder when its `.odin/artifacts` holds anything but reports
// (REPORT_KINDS: a report says how work went, never what the work is), or is a link: one
// to a missing folder is there too (and read as broken by status-artifacts.ts, never as
// absent). Otherwise, in a linked worktree (its own git dir is not the common one),
// `.odin/` is usually gitignored and lives only in the main checkout: home is the main
// worktree `git worktree list` names first, unless that is a bare repository. A list git
// refuses keeps home at the worktree, with a diagnostic. The feature is still picked by
// the worktree's branch, and the session state is still the worktree's own
// (status-activity.ts).
//
// With the main checkout as home, reviews and validation reports are read from both
// places. With the worktree as home, a note names the files that differ when the main
// checkout holds a feature of the same name; it never changes the step.

import {
	type Dirent,
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import type { AbsPath } from "./packet-types.ts";
import { ARTIFACTS, FEATURES, REPORT_KINDS } from "./status-artifacts.ts";
import type { Repo } from "./status-git.ts";

export type Home = {
	/** The folder `.odin/` is read under. */
	readonly root: AbsPath;
	/** The folders reviews and validation reports are read under, home first. */
	readonly reports: readonly AbsPath[];
	readonly diagnostics: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const isLink = (path: string): boolean =>
	lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** True for an entry of `.odin/artifacts` that is no report kind and no empty folder. */
const isWork = (dir: AbsPath, entry: Dirent): boolean => {
	if (REPORT_KINDS.has(entry.name)) return false;
	if (!entry.isDirectory()) return true;
	const all = { recursive: true, withFileTypes: true } as const;
	return readdirSync(join(dir, entry.name), all).some((e) => !e.isDirectory());
};

/** True when `.odin/artifacts` at `root` holds more than reports, is a link (or `.odin`
    is), or cannot be listed (status then says why). */
const hasOwnWork = (root: AbsPath): boolean => {
	const dir = join(root, ARTIFACTS);
	if (isLink(join(root, ".odin")) || isLink(dir)) return true;
	if (!existsSync(dir)) return false;
	try {
		const entries = readdirSync(dir, { withFileTypes: true });
		return entries.some((entry) => isWork(dir, entry));
	} catch {
		return true;
	}
};

const isLinked = (repo: Repo): boolean =>
	realPath(repo.gitDir) !== realPath(repo.commonDir);

/** The text of each `.md` file of the features under `root`, by its path from there. */
const featureTexts = (root: AbsPath): Map<string, string> => {
	const dir = join(root, FEATURES);
	if (!existsSync(dir)) return new Map();
	const names = readdirSync(dir, { recursive: true, encoding: "utf-8" });
	return new Map(
		names
			.filter((name) => name.endsWith(".md"))
			.map((name) => [
				name.replaceAll("\\", "/"),
				readFileSync(join(dir, name), "utf-8"),
			]),
	);
};

/** The files that differ in the features both places have. */
const differing = (own: AbsPath, main: AbsPath): string[] => {
	const [here, there] = [featureTexts(own), featureTexts(main)];
	const slugsOf = (texts: Map<string, string>) =>
		new Set([...texts.keys()].map((file) => file.split("/")[0]));
	const slugs = [slugsOf(here), slugsOf(there)];
	return [...new Set([...here.keys(), ...there.keys()])]
		.filter((file) => slugs.every((all) => all.has(file.split("/")[0])))
		.filter((file) => here.get(file) !== there.get(file))
		.sort();
};

const SHOWN = 3;

/** The note on a feature of the same name in the main checkout, or none. */
const differenceNote = (own: AbsPath, main: AbsPath): string[] => {
	try {
		const files = differing(own, main);
		if (files.length === 0) return [];
		const more =
			files.length > SHOWN ? ` and ${files.length - SHOWN} more` : "";
		return [
			`.odin/ read from this worktree; the main checkout ${main} differs in ${FEATURES}: ${files.slice(0, SHOWN).join(", ")}${more}`,
		];
	} catch (error) {
		return [
			`cannot compare .odin/ with the main checkout ${main}: ${messageOf(error)}`,
		];
	}
};

/** What the review file `review` (its path from a top folder, as a contract or a `Review:`
    trailer names it) says it reviewed, wherever `reports` (Home) holds it; null when none
    does, or two do that say different things. Throws when it cannot be read. */
export const reviewAt = (
	reports: Home["reports"],
	review: string,
): { readonly commit?: string; readonly branch?: string } | null => {
	const [found, ...more] = reports
		.map((at) => join(at, review))
		.filter((abs) => statSync(abs, { throwIfNoEntry: false })?.isFile())
		.map((abs) => parseFrontmatter(readFileSync(abs, "utf-8")));
	const isSame = more.every(
		(fm) => fm.commit === found?.commit && fm.branch === found?.branch,
	);
	return found !== undefined && isSame ? found : null;
};

/** The home of `repo`'s `.odin/` (see the header). */
export const homeOf = (repo: Repo): Home => {
	const { root } = repo;
	const own = (diagnostics: readonly string[] = []): Home => ({
		root,
		reports: [root],
		diagnostics,
	});
	if (!isLinked(repo)) return own();
	let main: AbsPath | null;
	try {
		const [first] = listWorktrees(root);
		main = first && !first.bare ? realPath(first.path) : null;
	} catch (error) {
		return own([`.odin/ read from this worktree: ${messageOf(error)}`]);
	}
	if (main === null || main === root) return own();
	if (hasOwnWork(root)) return own(differenceNote(root, main));
	return {
		root: main,
		reports: [main, root],
		diagnostics: [`.odin/ read from the main checkout ${main}`],
	};
};
