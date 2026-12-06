// evidence-out.ts — where `odin evidence --out <path>` may write the card. The path is
// made canonical the way the range's root is (real-path.mjs: the real path of its
// nearest existing ancestor plus the rest), so a Windows 8.3 or drive-case variant of
// the work tree is the work tree. Inside means strictly under a folder by whole path
// segments (`..card.md` at the root is inside). Refused (a UsageError): the git dir
// itself, and a work-tree path git does not ignore. The git dir and anything outside
// the work tree are fine. A git dir git cannot name is broken (a plain Error), never a
// default.

import { isAbsolute, relative, resolve } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { UsageError } from "./contract.ts";
import type { Range } from "./evidence-range.ts";
import { gitProblem, runGit } from "./git.ts";

/** The canonical folders a `--out` path is judged against. */
type Places = { readonly root: string; readonly git: string };

/** The work tree and git dir; throws (broken) when git cannot name the git dir. */
const placesOf = (range: Range): Places => {
	const run = runGit(range.root, ["rev-parse", "--git-dir"]);
	if (!run.ok)
		throw new Error(`git rev-parse --git-dir failed: ${gitProblem(run)}`);
	return {
		root: range.root,
		git: realPosix(resolve(range.root, run.stdout.trim())),
	};
};

/** `path` relative to `folder` with forward slashes, or null unless it lies strictly
    inside `folder`. */
const insideOf = (folder: string, path: string): string | null => {
	const r = relative(folder, path).replaceAll("\\", "/");
	const outside =
		r === "" || r === ".." || r.startsWith("../") || isAbsolute(r);
	return outside ? null : r;
};

/** True when git ignores the work-tree path `rel`; throws when git cannot say. */
const isIgnored = (places: Places, rel: string): boolean => {
	const ignored = runGit(places.root, ["check-ignore", "-q", "--", rel]);
	if (ignored.status === 0) return true;
	if (ignored.status !== 1)
		throw new Error(`git check-ignore failed: ${gitProblem(ignored)}`);
	return false;
};

/** True when the card may be written at the canonical `abs`. */
const writable = (places: Places, abs: string): boolean => {
	const rel = insideOf(places.root, abs);
	if (rel === null) return true;
	return insideOf(places.git, abs) !== null || isIgnored(places, rel);
};

/** The `--out` file `out` (from `cwd`), canonical; throws a UsageError when refused. */
export const outPath = (range: Range, out: string, cwd: string): string => {
	const abs = realPosix(resolve(cwd, out));
	const places = placesOf(range);
	const suggestion = `${insideOf(places.root, places.git) ?? places.git}/odin/evidence-card.md`;
	if (abs === places.git)
		throw new UsageError(
			`--out ${out} is the git dir itself: name a file under it (${suggestion})`,
		);
	if (writable(places, abs)) return abs;
	throw new UsageError(
		`--out ${out} is inside the work tree and not ignored by git: write the card under the git dir instead (${suggestion})`,
	);
};
