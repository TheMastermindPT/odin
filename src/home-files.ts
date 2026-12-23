// home-files.ts: the documents under one place's `.odin/artifacts/`, and what each says
// about the branch it is for. status-home.ts compares two places with it (a linked
// worktree and the main checkout), so it reads names and frontmatter only: approvals and
// acceptances are never read here. A folder that cannot be listed or a file that cannot
// be read is kept as such, never as absent.
//
// Importable: readPlace, Place, HomeDoc, hasFeature.

import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { AbsPath, RepoPath, Slug } from "./packet-types.ts";
import { ARTIFACTS } from "./status-artifacts.ts";

export type HomeDoc = {
	/** Relative to the place, with `/`. */
	readonly file: RepoPath;
	/** The folder under `.odin/artifacts/`: `features`, `designs`, `reviews`, ... */
	readonly kind: string;
	/** The feature of an `intent.md` or a slice file, null for every other document. */
	readonly slug: Slug | null;
	readonly isIntent: boolean;
	/** The branch it names: `build_branch:` for a slice file, else `branch:`. */
	readonly branch: string | null;
	/** Null when it could not be read. */
	readonly text: string | null;
};

export type Place = {
	readonly root: AbsPath;
	readonly docs: readonly HomeDoc[];
	/** Why its `.odin/artifacts/` could not be listed, or null. */
	readonly problem: string | null;
};

const readText = (abs: AbsPath): string | null => {
	try {
		return readFileSync(abs, "utf-8");
	} catch {
		return null;
	}
};

const FEATURE_DOC = /^features\/([^/]+)\/(intent\.md|slices\/[^/]+)$/;

/** The feature `path` (under `.odin/artifacts/`) is an intent or a slice file of. */
const slugOf = (path: string): Slug | null => {
	const [, slug = null, rest = ""] = FEATURE_DOC.exec(path) ?? [];
	return rest === "intent.md" || SLICE_FILE_NAME.test(basename(rest))
		? slug
		: null;
};

const docOf = (root: AbsPath, path: string): HomeDoc => {
	const file = `${ARTIFACTS}/${path}`;
	const text = readText(join(root, file));
	const { fm } = splitFrontmatter((text ?? "").replace(/^\uFEFF/, ""));
	const slug = slugOf(path);
	const isSlice = slug !== null && basename(dirname(path)) === "slices";
	return {
		file,
		kind: path.split("/")[0] ?? "",
		slug,
		isIntent: slug !== null && !isSlice,
		branch: (isSlice ? fm.build_branch : fm.branch) || null,
		text,
	};
};

/** Every `.md` document under the `.odin/artifacts/` of `root`, sorted by path. */
export const readPlace = (root: AbsPath): Place => {
	try {
		const names = readdirSync(join(root, ARTIFACTS), {
			recursive: true,
			encoding: "utf-8",
		});
		const docs = names
			.map((name) => name.replaceAll("\\", "/"))
			.filter((name) => name.endsWith(".md"))
			.sort()
			.map((name) => docOf(root, name));
		return { root, docs, problem: null };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { root, docs: [], problem: null };
		const problem = error instanceof Error ? error.message : String(error);
		return { root, docs: [], problem };
	}
};

/** True when `place` has the `intent.md` of a feature (of `slug`, when given). */
export const hasFeature = (place: Place, slug?: Slug): boolean =>
	place.docs.some((d) => d.isIntent && (slug === undefined || d.slug === slug));
