// reprove-support.mjs: the `--support <path>` overlay of a re-proof (odin#6). A
// re-proof runs the slice's new tests against the base's code, so a changed test-support
// file keeps its base version (#17); a call may name one with `--support` to write it
// from the commit instead. Each named path must be a changed, committed support file of
// the run's language (isPythonSupportCode in a Python run, isJsTestHelper in any other);
// a code file inside a `src` folder must be named as test support in the slice's approved
// contract (src-support.mjs). Any other path is a broken call naming the path and the rule
// it breaks.
//
// Importable-only: no CLI, no isMain.
// Importable: topPathOf (a path from the run folder as a path from the top folder),
// supportOverlay (the checked `--support` paths of a call).

import { basename, dirname, isAbsolute, posix, relative } from "node:path";
import { longPath, realPath } from "./real-path.mjs";
import { isJsTestHelper, isPythonSupportCode } from "./source-vocab.mjs";
import { isSrcCode, srcSupport } from "./src-support.mjs";

/** `path` from the top folder: a path that starts with the run folder (`prefix`, from
    the top folder; "" at the top) is from the top folder already, any other is from the
    run folder (as Test Contracts write a `--test` path). */
export const topPathOf = (prefix, path) =>
	!prefix || path.startsWith(`${prefix}/`) ? path : `${prefix}/${path}`;

/** True when a path from the top folder is outside it. */
const leaves = (path) =>
	path === ".." || path.startsWith("../") || isAbsolute(path);

/** `full` (an absolute path) from `realTop` when an ancestor of `full` resolves to
    `realTop` (macOS's `/var` symlink, Windows 8.3 short names, a symlink or junction to
    the repository); picks the outermost such ancestor so symlinks inside the repository
    are never followed. Undefined when no ancestor reaches `realTop`. */
const fromRealTop = (full, realTop) => {
	const parts = [];
	let cur = full;
	let found;
	for (;;) {
		if (relative(realTop, realPath(cur)) === "") found = [...parts];
		const parent = dirname(cur);
		if (parent === cur) break;
		parts.unshift(basename(cur));
		cur = parent;
	}
	return found?.join("/");
};

/** A `--support` path from the top folder: an absolute one placed from the top folder as
    given or through its real path (expanding Windows 8.3 short names and symlinked
    parents), any other by topPathOf; undefined when it leaves the repository. */
const fromTop = (path, { tops, realTop, prefix }) => {
	if (!isAbsolute(path)) {
		const at = posix.normalize(topPathOf(prefix, path));
		return leaves(at) ? undefined : at;
	}
	const full = longPath(path);
	const direct = tops
		.map((top) => relative(top, full).replace(/\\/g, "/"))
		.find((at) => !leaves(at));
	return direct ?? fromRealTop(full, realTop);
};

/** Why a change cannot be overlaid at all, or undefined. */
const refusedKind = ({ submodule, symlink, status }) => {
	if (submodule) return "submodule";
	if (symlink) return "symlink";
	if (status === "D") return "deleted";
	return undefined;
};

/** Whether the run may overlay the file at `at`: `{ why }` when it may not. It must be the
    run's support code, and inside a `src` folder, where even a fixture or mock folder sits
    beside production code, the slice's contract must name it (src-support.mjs, which may
    give a `note` on it). */
const judgeSupport = (at, { top, python, trees, facts, named }) => {
	if (isSrcCode(at, python))
		return srcSupport(at, named(at), { top, trees: trees(), python, facts });
	const isSupport = python ? isPythonSupportCode : isJsTestHelper;
	return isSupport(at)
		? {}
		: {
				why: "not support code for this run (only changed test-support files can be overlaid)",
			};
};

/** Whether a `--support` value (`at` from the top folder, undefined when it leaves the
    repository; `change`, the commit's change of it, if any) can be overlaid, as
    judgeSupport says: it must be a plain file the commit changed, and support code. */
const judgePath = ({ at, change }, run) => {
	if (at === undefined) return { why: "path leaves the repository" };
	if (change === undefined) return { why: "not changed by the commit" };
	const kind = refusedKind(change);
	return kind === undefined
		? judgeSupport(at, run)
		: { why: `cannot overlay a ${kind} entry` };
};

/** One `--support` path as `{ at, note }`, `at` from the top folder; one that cannot be
    overlaid throws. */
const checkSupport = (path, { changes, place, run }) => {
	const at = fromTop(path, place);
	const change =
		at === undefined ? undefined : changes.find((c) => c.path === at);
	const { why, note } = judgePath({ at, change }, run);
	if (why !== undefined) throw new Error(`--support ${path}: ${why}`);
	return { at, note };
};

/** The call's `--support` paths (`supports`, from the run folder `cwd` or the top folder
    `top`) checked against the commit's `changes` for a Python run or any other (`python`):
    `{ paths, notes }`, `paths` from the top folder, sorted, each once, `notes` what the
    developer should know of them. A path that fails a check throws. `trees()` reads both
    revisions and `contractSupport()` gives what the slice's approved contract names as test
    support (approved-retirements.mjs approvedSupport); each is called only for a file
    inside a `src` folder. `facts` is the section of `.odin/config.json`. */
export const supportOverlay = (
	supports,
	{ top, cwd, changes, python, trees, facts, contractSupport },
) => {
	const realTop = realPath(top);
	const prefix = relative(realTop, realPath(cwd)).replace(/\\/g, "/");
	const place = { tops: [top, realTop], realTop, prefix };
	const named = (at) => {
		const { lines, problem } = contractSupport();
		return { isNamed: lines.some((p) => fromTop(p, place) === at), problem };
	};
	const run = { top, python, trees, facts, named };
	const checked = new Map(
		supports
			.map((path) => checkSupport(path, { changes, place, run }))
			.map(({ at, note }) => [at, note]),
	);
	return {
		paths: [...checked.keys()].sort(),
		notes: [...checked.values()].filter(Boolean),
	};
};
