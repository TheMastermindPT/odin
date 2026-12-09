// reprove-support.mjs: the `--support <path>` overlay of a re-proof (odin#6). A
// re-proof runs the slice's new tests against the base's code, so a changed test-support
// file keeps its base version (#17); a call may name one with `--support` to write it
// from the commit instead. Each named path must be a changed, committed support file of
// the run's language (isPythonSupportCode in a Python run, isJsTestHelper in any other)
// outside any `src` folder: any other path is a broken call naming the path and the rule it breaks.
//
// Importable-only: no CLI, no isMain.
// Importable: topPathOf (a path from the run folder as a path from the top folder),
// supportOverlay (the checked `--support` paths of a call).

import { basename, dirname, isAbsolute, posix, relative } from "node:path";
import { longPath, realPath } from "./real-path.mjs";
import { isJsTestHelper, isPythonSupportCode } from "./source-vocab.mjs";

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

/** A path inside a `src` folder, at any depth (`packages/app/src/...` too). */
const IN_SRC = /(^|\/)src\//;

/** True for a path the call may overlay in a Python run (`python`) or any other: the
    run's support code, never inside a `src` folder, where even a fixture or mock folder
    sits beside production code (the default `not overlaid` listing is unchanged). */
const overlayable = (at, python) => {
	const isSupport = python ? isPythonSupportCode : isJsTestHelper;
	return isSupport(at) && !IN_SRC.test(at);
};

/** Why the `--support` value `path` (`at` from the top folder, undefined when it leaves
    the repository; `change`, the commit's change of it, if any) cannot be overlaid, or
    undefined when it can: it must be a plain file the commit changed, and overlayable. */
const refusal = (path, { at, change, python }) => {
	if (at === undefined) return `--support ${path}: path leaves the repository`;
	if (change === undefined)
		return `--support ${path}: not changed by the commit`;
	const kind = refusedKind(change);
	if (kind !== undefined)
		return `--support ${path}: cannot overlay a ${kind} entry`;
	if (overlayable(at, python)) return undefined;
	return `--support ${path}: not support code for this run (only changed test-support files can be overlaid)`;
};

/** One `--support` path from the top folder; a path refusal names throws. */
const checkSupport = (path, { changes, place, python }) => {
	const at = fromTop(path, place);
	const change =
		at === undefined ? undefined : changes.find((c) => c.path === at);
	const why = refusal(path, { at, change, python });
	if (why !== undefined) throw new Error(why);
	return at;
};

/** The call's `--support` paths (`supports`, from the run folder `cwd` or the top folder
    `top`) from the top folder, checked against the commit's `changes` for a Python run or
    any other (`python`): sorted, each once. A path that fails a check throws. */
export const supportOverlay = (supports, { top, cwd, changes, python }) => {
	const realTop = realPath(top);
	const prefix = relative(realTop, realPath(cwd)).replace(/\\/g, "/");
	const place = { tops: [top, realTop], realTop, prefix };
	const checked = supports.map((path) =>
		checkSupport(path, { changes, place, python }),
	);
	return [...new Set(checked)].sort();
};
