// real-path.mjs — the single owner of canonical ("real") paths. On Windows a folder can
// be named two ways: its long name and an 8.3 short alias (`C:\Users\RUNNER~1\...` for
// `C:\Users\runneradmin\...`). TEMP/TMP, so os.tmpdir() and the cwd of a process started
// there, can carry the short form, while git (`rev-parse --show-toplevel`) and
// realpathSync.native report the long one; `relative(toplevel, path)` then leaves the
// repository (`../../RUNNER~1/...`). Each CLI and hook converts its paths here ONCE, at
// its boundary (starting cwd, absolute path arguments, roots taken from os.tmpdir()),
// so everything inside compares like with like. realpathSync (JS) does NOT expand 8.3
// names; realpathSync.native does. Elsewhere it is plain realpath (symlinks resolved).
//
// longPath is the narrow form for a caller whose contract keeps links as given: it only
// expands 8.3 names (reprove-red outside a Python run, where a junction caller is broken).
//
// cwdPath is a folder in the form a process started there reads as its cwd: physical on
// POSIX, longPath on Windows.
//
// Importable: realPath, realPosix, realArg, shownPath, longPath, cwdPath, useRealCwd,
// isNetworkPath. Pure Node built-ins.

import { lstatSync, realpathSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	parse,
	relative,
	resolve,
	sep,
} from "node:path";

/** `\\?\C:\x` -> `C:\x`, `\\?\UNC\host\share` -> `\\host\share` (the native call can
    return the long-path prefix). */
const unprefixed = (path) =>
	path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");

// Two slashes and a computer's name, or the long-path spelling of the same; `\\?\C:\x`
// and `\\.\x` are on this computer.
const NETWORK = /^[\\/]{2}(?:\?[\\/]UNC[\\/]|(?![?.][\\/]))/i;

/** Does `path` name another computer (`\\server\share`, `//server/share`)? Only on
    Windows. Asking the file system for one searches the network, for seconds when no
    such computer exists, and a hook meets many that are only text (`\\bparse\\b`). */
export const isNetworkPath = (path) =>
	process.platform === "win32" && path.length > 2 && NETWORK.test(path);

/** The canonical form of `path` (absolute, or from the cwd): symlinks and junctions
    resolved and, on Windows, 8.3 short names expanded to long ones, without a `\\?\`
    prefix. A path that does not exist yet keeps its missing tail on its nearest existing
    ancestor, so an output or scratch path to be made is canonical too. A network path is
    given back as text, never looked up (isNetworkPath). */
export const realPath = (path) => {
	const full = resolve(path);
	if (isNetworkPath(full)) return unprefixed(full);
	try {
		return unprefixed(realpathSync.native(full));
	} catch {
		const parent = dirname(full);
		return parent === full ? full : join(realPath(parent), basename(full));
	}
};

/** realPath with forward slashes: the form git prints and the posix-keyed helpers use. */
export const realPosix = (path) => realPath(path).replaceAll("\\", "/");

/** A path argument made absolute: an absolute one canonical (realPath), a relative one
    resolved on `base` (default: the cwd, canonical once useRealCwd ran) with its own
    part kept as given, as before (a link inside the repository stays a link). */
export const realArg = (path, base = process.cwd()) =>
	isAbsolute(path) ? realPath(path) : resolve(base, path);

/** How a text for readers on other computers names the file `path` (absolute, or from the
    cwd): from the folder `top` on, or only its name when it lies outside `top`. */
export const shownPath = (path, top) => {
	const rel = relative(realPath(top), realPath(path)).replaceAll("\\", "/");
	return isAbsolute(rel) || rel.startsWith("../") ? basename(path) : rel;
};

/** The long name of the entry `at` (named `part` in its folder): a link, or an entry
    that cannot be read, keeps `part`. */
const longName = (at, part) => {
	try {
		return lstatSync(at).isSymbolicLink()
			? part
			: basename(realpathSync.native(at));
	} catch {
		return part;
	}
};

/** `path` made absolute with each Windows 8.3 short name (a `~` in it) expanded to its
    long name, links and junctions kept as given; elsewhere, or with no `~`, just
    absolute. Only `~` parts cost a file-system call. */
export const longPath = (path) => {
	const full = resolve(path);
	if (process.platform !== "win32" || !full.includes("~")) return full;
	const { root } = parse(full);
	let out = root;
	for (const part of full.slice(root.length).split(sep).filter(Boolean)) {
		const at = join(out, part);
		out = part.includes("~") ? join(out, longName(at, part)) : at;
	}
	return out;
};

/** `path`, an existing folder, as a process started in it reads its own cwd: on POSIX
    the physical path (getcwd resolves symlinks, so macOS's /var/... is /private/var/...),
    on Windows longPath (8.3 names expanded, junctions kept as given). For an in-process
    caller that hands over a folder instead of being started in it. */
export const cwdPath = (path) =>
	process.platform === "win32" ? longPath(path) : realPath(path);

/** Moves the process to the canonical form of its cwd (a no-op when it already is) and
    returns that cwd. Called once at a CLI's or hook's entry, before any path is read
    from the cwd, so git output and cwd-relative paths share one spelling. */
export const useRealCwd = () => {
	const here = process.cwd();
	const real = realPath(here);
	if (real !== here) process.chdir(real);
	return real;
};
