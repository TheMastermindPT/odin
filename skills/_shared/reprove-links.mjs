// reprove-links.mjs: keeps a re-proof's `--link` folders unchanged (odin#67).
// A linked folder (node_modules, .venv) was installed from the working tree's install
// inputs (isInstallInput: manifests, lockfiles, package-manager config, `patches/`).
// When the scratch copy holds other install inputs in the linked folder's package (its
// parent folder or any folder above it, up to the top folder, each with its `patches/`
// folder), a package manager the test runs reinstalls through the link and rewrites the
// real folder, so that run is a broken call before anything is built (unsafeLinkError).
// A pyproject.toml that differs only in tables no install or test run reads (a linter's or
// a mutation tool's settings) is no other input (pyproject-inputs.mjs); one that cannot be
// parsed is compared whole.
// Only files git tracks at the scratch revision or in the index are compared: a file git
// ignores is the same (absent) at every revision, so it is never a reason to refuse.
// A run that writes through a link anyway is caught after it (linkSnapshot,
// changedLinkError), without hashing the whole folder: its top-level entries and those
// of its `@scope`, `.pnpm` and `.bin` folders (name, kind, link target), the content of
// the package managers' state files and the modification time of the folder, of
// `.pnpm` and of each package entry at the root and in an `@scope` folder. Any change
// is broken, but a tool cache (a dot folder at the root that is no package manager's, such
// as `.vite` or `.vitest-cache`) that the run creates or writes, with the root's new
// modification time it explains: a package swapped in the same run still changes that
// package's own time. Not seen: a
// same-version swap inside pnpm's `.pnpm/<pkg>/node_modules` (no time recorded there),
// and a swap by a copy that keeps modification times (`cp -a`). Detection only: the real folder is not restored, the
// message says to reinstall it.
//
// Importable: unsafeLinkError, linkSnapshot, changedLinkError.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { samePyprojectInputs } from "./pyproject-inputs.mjs";
import { isInstallInput } from "./source-vocab.mjs";

const slashed = (p) => p.replace(/\\/g, "/");

/** git's stdout as bytes, run in the top folder; a failure throws one line naming git. */
const gitBytes = (top, args) => {
	try {
		return execFileSync("git", args, {
			cwd: top,
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 256 * 1024 * 1024,
		});
	} catch (error) {
		const why = String(error.stderr ?? error.message)
			.trim()
			.split("\n")[0];
		throw new Error(`git ${args[0]} failed: ${why}`);
	}
};

/** git's stdout as text. */
const gitTop = (top, args) => gitBytes(top, args).toString("utf-8");

/** The folders whose install inputs a linked folder was installed from: the top folder
    ("") and every folder down to the link's parent ("web/node_modules" → "web", ""). */
const ownerFolders = (inside) => {
	const parts = slashed(inside).split("/").filter(Boolean).slice(0, -1);
	return parts.map((_, at) => parts.slice(0, at + 1).join("/")).concat("");
};

/** True when `path` is an install input of `folder`: directly in it, or under its
    `patches/` folder. */
const inputOf = (folder, path) => {
	const prefix = folder ? `${folder}/` : "";
	if (!path.startsWith(prefix)) return false;
	const rest = path.slice(prefix.length);
	return (
		(!rest.includes("/") || rest.startsWith("patches/")) && isInstallInput(path)
	);
};

/** The pathspec of `folder` (everything, for the top folder). */
const under = (folder) => (folder ? ["--", `${folder}/`] : []);

/** The install inputs `rev` tracks for `folder`, as `path → oid`. */
const inputsAt = (top, rev, folder) => {
	const listing = gitTop(top, ["ls-tree", "-r", "-z", rev, ...under(folder)]);
	const found = new Map();
	for (const entry of listing.split("\0").filter(Boolean)) {
		const [meta, path] = entry.split("\t");
		const [, type, oid] = meta.split(" ");
		if (type === "blob" && inputOf(folder, path)) found.set(path, oid);
	}
	return found;
};

/** The install inputs the index tracks for `folder`. */
const trackedInputs = (top, folder) =>
	gitTop(top, ["ls-files", "-z", ...under(folder)])
		.split("\0")
		.filter((path) => path && inputOf(folder, path));

/** The working tree's content of `paths`, as `path → oid` (git's hash, so line-ending
    filters match the checkout's); a path that is not a file on disk is left out. */
const oidsOnDisk = (top, paths) => {
	const present = paths.filter(
		(path) => lstatSafe(join(top, path))?.isDirectory() === false,
	);
	if (present.length === 0) return new Map();
	const oids = gitTop(top, ["hash-object", "--", ...present])
		.trim()
		.split("\n");
	return new Map(present.map((path, at) => [path, oids[at].trim()]));
};

/** The install inputs of `folder` the scratch copy of `build` holds: `build.parent`'s,
    with the overlaid paths taken from `build.commit` and the removed ones gone. */
const scratchInputs = (top, build, folder) => {
	const found = inputsAt(top, build.parent, folder);
	const overlaid = build.paths.filter((path) => inputOf(folder, path));
	if (overlaid.length > 0) {
		const fromCommit = inputsAt(top, build.commit, folder);
		for (const path of overlaid) {
			if (fromCommit.has(path)) found.set(path, fromCommit.get(path));
		}
	}
	for (const path of build.removed) found.delete(path);
	return found;
};

/** True when the install input `path` is the same in the scratch copy (blob `oid`) as on
    disk (`diskOid`): the same content, or a pyproject.toml held by both that differs only
    in tables no install or test run reads. */
const isSameInput = (top, path, oid, diskOid) => {
	if (oid === diskOid) return true;
	if (basename(path) !== "pyproject.toml") return false;
	const isOnBothSides = [oid, diskOid].every((id) => id !== undefined);
	if (!isOnBothSides) return false;
	return samePyprojectInputs(
		gitBytes(top, ["cat-file", "blob", oid]),
		readFileSync(join(top, path)),
	);
};

/** The tracked install inputs of one link's package that differ between the scratch
    copy and the working tree, sorted. */
const changedInputs = (top, build, inside) =>
	ownerFolders(inside)
		.flatMap((folder) => {
			const scratch = scratchInputs(top, build, folder);
			const paths = [
				...new Set([...scratch.keys(), ...trackedInputs(top, folder)]),
			];
			const real = oidsOnDisk(top, paths);
			return paths.filter(
				(path) => !isSameInput(top, path, scratch.get(path), real.get(path)),
			);
		})
		.sort();

/** The broken detail when a link is unsafe for the scratch copy of `build` (`at` names
    that revision in the message), else undefined. */
export const unsafeLinkError = (top, links, build, at) => {
	for (const { link, inside } of links) {
		const changed = changedInputs(top, build, inside);
		if (changed.length > 0) {
			return `dependencies changed: ${changed.join(", ")}; --link ${link} is unsafe at ${at}: a package manager in the run would rewrite the real folder; re-run without --link and install in the command`;
		}
	}
	return undefined;
};

/** The lstat of `path`, or undefined when it does not exist. */
const lstatSafe = (path) => {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
};

/** One entry's kind: a link with its target, a folder, a file or other. */
const kindOf = (path) => {
	const stat = lstatSafe(path);
	if (stat === undefined) return "missing";
	if (stat.isSymbolicLink()) return `link:${readlinkSync(path)}`;
	if (stat.isDirectory()) return "dir";
	return stat.isFile() ? "file" : "other";
};

/** The names in `folder`, or none when it cannot be read. */
const namesIn = (folder) => {
	try {
		return readdirSync(folder);
	} catch {
		return [];
	}
};

/** The package managers' state files at a linked folder's root, whose content an
    install rewrites (pnpm, npm, Yarn). */
const STATE_FILES = [
	".modules.yaml",
	".package-lock.json",
	".yarn-state.yml",
	".yarn-integrity",
	".pnpm/lock.yaml",
];
/** The folders below the root whose entries an install adds, removes or relinks. */
const LISTED = [".pnpm", ".bin"];
/** The folders whose modification time an install changes ("" is the root). */
const TIMED = ["", ".pnpm"];

/** The content hash of `path`, or "missing". */
const contentOf = (path) => {
	try {
		return createHash("sha256").update(readFileSync(path)).digest("hex");
	} catch {
		return "missing";
	}
};

/** True for an `@scope` folder at the root (`at` is ""). */
const isRootScope = (at, name, kind) =>
	at === "" && kind === "dir" && name.startsWith("@");

/** True when `at` is the root or one of its `@scope` folders: where packages live. */
const holdsPackages = (at) =>
	at === "" || (at.startsWith("@") && !at.includes("/"));

/** True for a package entry (a folder or link where packages live) whose own
    modification time a swap changes; a tool cache is left out, as a run may write it. */
const isTimedPackage = (at, name, kind) =>
	holdsPackages(at) &&
	!(at === "" && isToolCache(name, kind)) &&
	(kind === "dir" || kind.startsWith("link:"));

/** The entries of `folder` (`at` its name in the snapshot, "" for the root) as
    `name → kind`, set into `kinds`; an `@scope` folder of the root is listed too, and
    each package entry's modification time is set as `<name> (modified)`. */
const listInto = (kinds, folder, at) => {
	for (const name of namesIn(folder)) {
		const key = at ? `${at}/${name}` : name;
		const kind = kindOf(join(folder, name));
		kinds.set(key, kind);
		if (isTimedPackage(at, name, kind)) {
			kinds.set(`${key} (modified)`, modifiedOf(join(folder, name)));
		}
		if (isRootScope(at, name, kind)) listInto(kinds, join(folder, name), key);
	}
};

/** The modification time of `path` itself (a link's own, not its target's). */
const modifiedOf = (path) => String(lstatSafe(path)?.mtimeMs ?? "missing");

/** What a linked folder looks like, cheaply, as `label → value`: the entries of its
    root, `@scope`, `.pnpm` and `.bin` folders, its state files' content and the
    modification time of the root, `.pnpm` and each package entry (root and `@scope`,
    tool caches left out). */
export const linkSnapshot = (target) => {
	const kinds = new Map();
	listInto(kinds, target, "");
	for (const folder of LISTED) listInto(kinds, join(target, folder), folder);
	for (const file of STATE_FILES) {
		kinds.set(`${file} (content)`, contentOf(join(target, file)));
	}
	for (const folder of TIMED) {
		kinds.set(`${folder || "."} (modified)`, modifiedOf(join(target, folder)));
	}
	return kinds;
};

/** The dot folders at the root that a package manager writes. */
const MANAGER_FOLDERS = new Set([
	...LISTED,
	".store",
	".bun",
	".deno",
	".yarn",
	".ignored",
]);
/** True for a tool's cache at the root (`.vite`, `.vitest-cache`, `.cache`), which a test
    run may create or write: a folder whose name begins with a dot is no package, since no
    package may have such a name. */
const isToolCache = (name, kind) =>
	kind === "dir" && name.startsWith(".") && !MANAGER_FOLDERS.has(name);
const ROOT_MODIFIED = ". (modified)";
const MODIFIED = / \(modified\)$/;

/** The labels whose value the run changed, added or removed, sorted. A tool cache the
    run created is not a change, and it explains the root's new modification time; any
    other change still is, a package swap among them: each package entry's own
    modification time is in the snapshot, so the root's is not needed to see one. */
const changedEntries = (before, after) => {
	const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
		(label) => before.get(label) !== after.get(label),
	);
	const caches = changed.filter(
		(label) => !before.has(label) && isToolCache(label, after.get(label)),
	);
	const explained = new Set(
		caches.length > 0 ? [...caches, ROOT_MODIFIED] : [],
	);
	// An entry named as changed needs no second label for its new time.
	const named = new Set(changed);
	for (const label of changed) {
		if (MODIFIED.test(label) && named.has(label.replace(MODIFIED, "")))
			explained.add(label);
	}
	return changed.filter((label) => !explained.has(label)).sort();
};

/** The broken detail when the run changed a linked folder (`before`: each link's
    snapshot, in order), else undefined. */
export const changedLinkError = (links, before) => {
	for (const [at, { link, target }] of links.entries()) {
		const changed = changedEntries(before[at], linkSnapshot(target));
		if (changed.length > 0) {
			return `linked folder changed by the run: ${link} (${changed.join(", ")}); reinstall its dependencies in the working tree`;
		}
	}
	return undefined;
};
