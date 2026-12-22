// approval-copies.mjs: where the approved copies of an artifact live. Which one governs, and
// whether the artifact still matches it, is approval-match.mjs's answer.
//
// Importable: artifactHome, evidenceDirs, approvedCopies, approvedCopyDir.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

const ARTIFACTS = "/.odin/artifacts/";
/** A file of a feature folder: `features/<slug>/<path>.md` under `.odin/artifacts/`. */
const FEATURE_FILE = /^features\/([^/]+)\/(.+)\.md$/;

/** Where `artifactPath`'s approved copies live, or null outside `.odin/artifacts/`:
    `{ home, evidence }`, `home` the folder holding `.odin/` and `evidence` the path
    under `.odin/evidence/`. A flat artifact uses its file name (`designs/brief.md` ->
    `brief`); a feature file its feature-relative path (`features/<slug>/intent.md` ->
    `features/<slug>/intent`, `features/<slug>/slices/01-s1.md` ->
    `features/<slug>/slices/01-s1`), so two features' slice files of the same name never
    share approved copies. */
function evidenceHome(artifactPath) {
	const p = artifactPath.replaceAll("\\", "/");
	const at = p.lastIndexOf(ARTIFACTS);
	if (at === -1) return null;
	const feature = FEATURE_FILE.exec(p.slice(at + ARTIFACTS.length));
	const evidence = feature
		? `features/${feature[1]}/${feature[2]}`
		: basename(p).replace(/\.md$/, "");
	return { home: p.slice(0, at), evidence };
}

const evidenceDir = (home, evidence) =>
	resolve(home, ".odin", "evidence", ...evidence.split("/"));

/** The folder holding `.odin/` for `artifactPath`, or null outside `.odin/artifacts/`. */
export function artifactHome(artifactPath) {
	const where = evidenceHome(artifactPath);
	return where ? resolve(where.home || "/") : null;
}

/** The evidence folders of `artifactPath` (evidenceHome), there or not: beside the
    `.odin/artifacts/` folder that holds it, and at the same place in the main worktree
    (candidate-workflow.md). */
export function evidenceDirs(artifactPath) {
	const where = evidenceHome(artifactPath);
	if (!where) return [];
	const homes = [where.home, mainWorktreeTwin(where.home)].filter(Boolean);
	return [...new Set(homes.map((h) => evidenceDir(h, where.evidence)))];
}

/** The approved copies of `artifactPath`: `approved-*.md` in its evidence folders. */
export const approvedCopies = (artifactPath) =>
	evidenceDirs(artifactPath).flatMap(listApproved);

/** Where a new approved copy of `artifactPath` goes: its evidence folder (evidenceHome)
    beside the artifact's own `.odin/`, unless that folder is gitignored in a linked
    worktree, where the copy would be lost with the worktree: then in the main worktree.
    A repository that tracks its evidence keeps each worktree's copy in that worktree, so
    parallel workers do not write into the main checkout. Null for a file outside
    `.odin/artifacts/`. */
export function approvedCopyDir(artifactPath) {
	const where = evidenceHome(artifactPath);
	if (!where) return null;
	const own = evidenceDir(where.home, where.evidence);
	if (!isIgnored(where.home, own)) return own;
	return evidenceDir(
		mainWorktreeTwin(where.home) ?? where.home,
		where.evidence,
	);
}

/** True when git ignores files in `folder` for the repository at `dir`; false when it
    does not, or outside a git repository. */
function isIgnored(dir, folder) {
	const probe = join(folder, "approved-probe.md");
	const res = spawnSync(
		"git",
		["check-ignore", "-q", "--no-index", "--", probe],
		{ cwd: dir },
	);
	return res.status === 0;
}

/** The `approved-*.md` files in `dir`; none when it does not exist. */
const listApproved = (dir) =>
	existsSync(dir)
		? readdirSync(dir)
				.filter((name) => /^approved-.*\.md$/.test(name))
				.map((name) => join(dir, name))
		: [];

/** The folder at the same place in the main worktree when `dir` sits in a linked one:
    .odin/evidence is gitignored, so approved copies live only in the main checkout.
    `dir` itself in the main worktree; null outside a git repository. Kept per folder for
    the run once known: `odin status` asks it several times for every slice. */
const twins = new Map();
function mainWorktreeTwin(dir) {
	const known = twins.get(dir);
	if (known !== undefined) return known;
	const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
	const top = git(["rev-parse", "--show-toplevel"]);
	const common = git([
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (top.status !== 0 || common.status !== 0) return null;
	const twin = join(
		dirname(common.stdout.trim()),
		relative(top.stdout.trim(), dir),
	);
	twins.set(dir, twin);
	return twin;
}
