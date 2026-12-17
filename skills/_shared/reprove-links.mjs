// reprove-links.mjs: keeps a re-proof's `--link` folders unchanged (odin#67).
// A linked folder (node_modules, .venv) was installed from the working tree's dependency
// manifests. When the scratch copy holds other manifests in the linked folder's package
// (its parent folder or any folder above it, up to the top folder), a package manager
// the test runs reinstalls through the link and rewrites the real folder, so that run is
// a broken call before anything is built (unsafeLinkError). A run that writes through a
// link anyway is caught after it (linkSnapshot, changedLinkError): a top-level entry (or
// one inside an `@scope` folder) removed, retyped or pointed elsewhere, or a new one not
// starting with a dot (tool caches such as `.vite` stay allowed), is broken. Detection
// only: the real folder is not restored, the message says to reinstall it.
//
// Importable: unsafeLinkError, linkSnapshot, changedLinkError.

import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { isManifest } from "./source-vocab.mjs";

const slashed = (p) => p.replace(/\\/g, "/");

/** git's stdout as text, run in the top folder; a failure throws one line naming git. */
const gitTop = (top, args) => {
	try {
		return execFileSync("git", args, {
			cwd: top,
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 64 * 1024 * 1024,
		});
	} catch (error) {
		const why = String(error.stderr ?? error.message)
			.trim()
			.split("\n")[0];
		throw new Error(`git ${args[0]} failed: ${why}`);
	}
};

/** The folders whose manifests a linked folder was installed from: the top folder ("")
    and every folder down to the link's parent ("web/node_modules" → "", "web"). */
const ownerFolders = (inside) => {
	const parts = slashed(inside).split("/").filter(Boolean).slice(0, -1);
	return parts.map((_, at) => parts.slice(0, at + 1).join("/")).concat("");
};

/** The manifest blobs `rev` holds directly in `folder`, as `path → oid`. */
const manifestsAt = (top, rev, folder) => {
	const listing = gitTop(top, [
		"ls-tree",
		"-z",
		rev,
		...(folder ? ["--", `${folder}/`] : []),
	]);
	const found = new Map();
	for (const entry of listing.split("\0").filter(Boolean)) {
		const [meta, path] = entry.split("\t");
		const [, type, oid] = meta.split(" ");
		if (type === "blob" && isManifest(path)) found.set(path, oid);
	}
	return found;
};

/** The manifest files the working tree holds directly in `folder`, tracked or not, as
    `path → oid` (git's hash, so line-ending filters match the checkout's). */
const manifestsOnDisk = (top, folder) => {
	let entries;
	try {
		entries = readdirSync(join(top, folder), { withFileTypes: true });
	} catch {
		return new Map();
	}
	const paths = entries
		.filter((entry) => !entry.isDirectory() && isManifest(entry.name))
		.map((entry) => (folder ? `${folder}/${entry.name}` : entry.name));
	if (paths.length === 0) return new Map();
	const oids = gitTop(top, ["hash-object", "--", ...paths])
		.trim()
		.split("\n");
	return new Map(paths.map((path, at) => [path, oids[at].trim()]));
};

/** The manifests in `folder` the scratch copy of `build` holds: `build.parent`'s, with
    the overlaid paths taken from `build.commit` and the removed ones gone. */
const scratchManifests = (top, build, folder) => {
	const found = manifestsAt(top, build.parent, folder);
	const overlaid = build.paths.filter((path) => isManifest(path));
	if (overlaid.length > 0) {
		const fromCommit = manifestsAt(top, build.commit, folder);
		for (const path of overlaid) {
			if (fromCommit.has(path)) found.set(path, fromCommit.get(path));
		}
	}
	for (const path of build.removed) found.delete(path);
	return found;
};

/** The manifests of one link's package that differ between the scratch copy and the
    working tree, sorted. */
const changedManifests = (top, build, inside) =>
	ownerFolders(inside)
		.flatMap((folder) => {
			const scratch = scratchManifests(top, build, folder);
			const real = manifestsOnDisk(top, folder);
			const paths = new Set([...scratch.keys(), ...real.keys()]);
			return [...paths].filter((path) => scratch.get(path) !== real.get(path));
		})
		.sort();

/** The broken detail when a link is unsafe for the scratch copy of `build` (`at` names
    that revision in the message), else undefined. */
export const unsafeLinkError = (top, links, build, at) => {
	for (const { link, inside } of links) {
		const changed = changedManifests(top, build, inside);
		if (changed.length > 0) {
			return `dependencies changed: ${changed.join(", ")}; --link ${link} is unsafe at ${at}: a package manager in the run would rewrite the real folder; re-run without --link and install in the command`;
		}
	}
	return undefined;
};

/** One entry's kind: a link with its target, a folder, a file or other. */
const kindOf = (path) => {
	try {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) return `link:${readlinkSync(path)}`;
		if (stat.isDirectory()) return "dir";
		return stat.isFile() ? "file" : "other";
	} catch {
		return "missing";
	}
};

/** The names in `folder`, or none when it cannot be read. */
const namesIn = (folder) => {
	try {
		return readdirSync(folder);
	} catch {
		return [];
	}
};

/** A linked folder's top-level entries and those of its `@scope` folders, as
    `name → kind`. */
export const linkSnapshot = (target) => {
	const kinds = new Map();
	for (const name of namesIn(target)) {
		const kind = kindOf(join(target, name));
		kinds.set(name, kind);
		if (name.startsWith("@") && kind === "dir") {
			for (const inner of namesIn(join(target, name))) {
				kinds.set(`${name}/${inner}`, kindOf(join(target, name, inner)));
			}
		}
	}
	return kinds;
};

/** The entries the run changed: removed or of another kind, or added without a dot. */
const changedEntries = (before, after) => {
	const removedOrChanged = [...before].filter(
		([name, kind]) => after.get(name) !== kind,
	);
	const added = [...after.keys()].filter(
		(name) => !before.has(name) && !name.startsWith("."),
	);
	return [...removedOrChanged.map(([name]) => name), ...added].sort();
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
