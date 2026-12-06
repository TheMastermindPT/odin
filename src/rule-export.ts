// rule-export.ts: the flat export a rule ratchet's ast-grep scan reads (Graduate-to-Rule
// S1). Every wanted blob committed at a revision is written into ONE flat folder as
// `f<n>.<ext>`, the extension lower-cased, with an index from each flat name back to its
// git path. No git path is ever used as a file system path, so every one survives the
// round trip: folders that differ only in case, a Windows reserved name, a backslash in
// a name, a dot folder. Every `ast-grep-ignore` is overwritten by the same-length inert
// `odin-no-ignore!`, so lines and columns stay put (R2).
// A target is `unsure`, never written, when it is a link, has a `.` or `..` part (by `/`
// or `\`), is over MAX_BLOB_BYTES or cannot be read by git, is binary, is not strict
// UTF-8, or is a Git LFS pointer: ast-grep would skip or misread it silently. An empty
// blob is not written either (ast-grep skips it, and it holds no hit), nor unsure.
//
// Importable: extOf, exportFlat, and the FlatExport type.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { looksBinary } from "../skills/_shared/lane.mjs";
import {
	blobSizes,
	type GitRepo,
	MAX_BLOB_BYTES,
	readBlobs,
	type Target,
} from "./scan-git.ts";

/** A `/`-separated path from the repository root, as git lists it. */
type GitPath = string;

/** What the export wrote: each flat name's git path and the reverse, and the targets it
    could not write. */
export type FlatExport = {
	readonly pathOf: ReadonlyMap<string, GitPath>;
	readonly flatOf: ReadonlyMap<GitPath, string>;
	readonly unsure: ReadonlySet<GitPath>;
};

const IGNORE_TOKEN = Buffer.from("ast-grep-ignore");
/** How a Git LFS pointer starts, whatever its line ends (as git-rev.ts reads it). */
const LFS_POINTER = Buffer.from("version https://git-lfs.github.com/spec/v1");
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });
const INERT_TOKEN = Buffer.from("odin-no-ignore!");

/** The extension of `path`'s last part, lower case, or null when it has none: a part
    with no dot, or whose only dot leads it (`.ts` is a dotfile, not TypeScript). */
export const extOf = (path: GitPath): string | null => {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
};

/** True when a part of `path`, cut at `/` or `\`, is empty, `.` or `..`. */
const climbs = (path: GitPath): boolean =>
	path
		.split(/[\\/]/)
		.some((part) => part === "" || part === "." || part === "..");

/** `bytes` with every `ast-grep-ignore` overwritten by the same-length inert token. */
const neutralized = (bytes: Buffer): Buffer => {
	const out = Buffer.from(bytes);
	for (
		let at = out.indexOf(IGNORE_TOKEN);
		at >= 0;
		at = out.indexOf(IGNORE_TOKEN, at)
	)
		INERT_TOKEN.copy(out, at);
	return out;
};

/** The bytes of each target that can be read whole; a link has none. */
const readTargets = (repo: GitRepo, targets: readonly Target[]) => {
	const blobs = targets.filter((t) => !t.link);
	const sizes = blobSizes(
		repo,
		blobs.map((t) => t.oid),
	);
	const fits = blobs.flatMap((t) => {
		const size = sizes.get(t.oid);
		return size != null && size <= MAX_BLOB_BYTES ? [{ oid: t.oid, size }] : [];
	});
	const bytes = readBlobs(repo, fits);
	return (t: Target): Buffer | null =>
		t.link || climbs(t.path) ? null : (bytes.get(t.oid) ?? null);
};

/** True when `bytes` decode as strict UTF-8. */
const isUtf8 = (bytes: Buffer): boolean => {
	try {
		STRICT_UTF8.decode(bytes);
		return true;
	} catch {
		return false;
	}
};

/** True when `bytes` can be handed to ast-grep as source text. */
const isSource = (bytes: Buffer | null): bytes is Buffer =>
	bytes !== null &&
	!looksBinary(bytes) &&
	!bytes.subarray(0, LFS_POINTER.length).equals(LFS_POINTER) &&
	isUtf8(bytes);

/** Writes each of `targets` (all with an extension) flat into `dir`, but an empty one. */
export const exportFlat = (
	repo: GitRepo,
	targets: readonly Target[],
	dir: string,
): FlatExport => {
	const bytesOf = readTargets(repo, targets);
	const pathOf = new Map<string, GitPath>();
	const flatOf = new Map<GitPath, string>();
	const unsure = new Set<GitPath>();
	for (const target of targets) {
		const bytes = bytesOf(target);
		if (bytes?.length === 0) continue;
		if (!isSource(bytes)) {
			unsure.add(target.path);
			continue;
		}
		const flat = `f${pathOf.size}.${extOf(target.path)}`;
		writeFileSync(join(dir, flat), neutralized(bytes));
		pathOf.set(flat, target.path);
		flatOf.set(target.path, flat);
	}
	return { pathOf, flatOf, unsure };
};
