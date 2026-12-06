// scan-git.ts — what `odin scan` (scan.ts) reads from git, and only from git: the files
// each mode looks at, their blob sizes, their bytes and the lines a change adds. Nothing
// here reads the working tree, so `--all` and `--staged` are immune to a dirty one.
//
//   range    `git diff --raw -z -M <A..B | A...B>`: the files the range changes
//   all      `git ls-tree -r -z -l HEAD`: every blob tracked at HEAD, all lines new;
//            an unborn HEAD has none
//   staged   `git diff --cached --raw -z -M <HEAD | the empty tree>`: the index
//
// A deleted file is no target, and neither is a submodule (mode 160000). A symbolic link
// (120000) is a target marked `link`: its path is checked, but its blob is its target
// path, not content, so it is never sized or read. Sizes come from
// `git cat-file --batch-check` before any blob is read, so a huge blob is never loaded;
// a missing object reads as size null. Bytes come from `git cat-file --batch`.
// Lockfile drift (scan-drift.ts) also lists every path on the head side: `git ls-tree -r`
// of the range's far side, or `git ls-files` for the index.

import { spawnSync } from "node:child_process";
import { type GitRun, gitProblem, nulFields, runGit } from "./git.ts";

export type ScanMode =
	| { readonly kind: "range"; readonly spec: string }
	| { readonly kind: "all" }
	| { readonly kind: "staged" };

/** One file a mode looks at: its new blob, and the old one to diff against (null when
    every line is new). */
export type Target = {
	readonly path: string;
	/** The diff status letter (A, M, C, R, T, U, X); `--all` reads as A. */
	readonly status: string;
	readonly oid: string;
	readonly oldOid: string | null;
	/** A symbolic link: only its path is checked, its blob is never read. */
	readonly link: boolean;
};

/** The repository a scan reads, by its real top folder. */
export type GitRepo = { readonly top: string };

/** A blob to read, with its size from blobSizes. */
export type SizedBlob = { readonly oid: string; readonly size: number };

/** A git call that feeds stdin and reads stdout as bytes. */
type BatchCall = {
	readonly args: readonly string[];
	readonly oids: readonly string[];
	readonly maxBuffer: number;
};

// git's empty tree: what an unborn HEAD is compared against.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const SUBMODULE = "160000";
const SYMLINK = "120000";
const NO_OBJECT = /^0+$/;
const MAX_BATCH_BYTES = 32 * 1024 * 1024;
/** The largest blob a scan reads; a bigger one is `too-large`, sized before it is read. */
export const MAX_BLOB_BYTES = 2 * 1024 * 1024;
const RAW = ["--raw", "-z", "-M", "--no-abbrev", "--no-relative"];

/** The first line git wrote on stderr, or why it did not run. */
const problemOf = (res: ReturnType<typeof spawnSync>): string => {
	const stderr = res.stderr?.toString().trim().split("\n")[0];
	return stderr || res.error?.message || `exit ${String(res.status)}`;
};

/** `git <call.args>` in `repo` with the call's oids on stdin, one per line; stdout as
    bytes, or a thrown error naming the problem. */
const gitBatch = (repo: GitRepo, call: BatchCall): Buffer => {
	const res = spawnSync("git", ["-c", "core.quotepath=off", ...call.args], {
		cwd: repo.top,
		input: `${call.oids.join("\n")}\n`,
		maxBuffer: call.maxBuffer,
	});
	if (res.status !== 0) throw new Error(problemOf(res));
	return res.stdout;
};

/** The stdout of a git call that must work; throws naming `what` otherwise. */
const gitOut = (
	repo: GitRepo,
	args: readonly string[],
	what: string,
): string => {
	const run = runGit(repo.top, args);
	if (!run.ok) throw new Error(`${what}: ${gitProblem(run)}`);
	return run.stdout;
};

/** True when a `for-each-ref` run listed nothing and warned about nothing. */
const listedNothing = (run: GitRun): boolean =>
	run.ok && run.stdout.trim() === "" && run.stderr === "";

/** True when HEAD names a commit; false when its branch is unborn (it does not exist
    and nothing is wrong with it). A HEAD that is neither is a broken call. */
export const headIsBorn = (repo: GitRepo): boolean => {
	if (runGit(repo.top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]).ok)
		return true;
	const branch = gitOut(
		repo,
		["symbolic-ref", "-q", "HEAD"],
		"HEAD names no commit",
	).trim();
	const listed = runGit(repo.top, [
		"for-each-ref",
		"--format=%(refname)",
		branch,
	]);
	if (listedNothing(listed)) return false;
	throw new Error(`HEAD's branch cannot be read: ${gitProblem(listed)}`);
};

/** One `--raw` record: its target (null for a deletion or a submodule) and
    how many fields it took (a rename or copy names two paths, the new one last). */
const rawRecord = (meta: string, paths: readonly string[]) => {
	const [oldMode = "", newMode = "", oldOid = "", oid = "", status = ""] = meta
		.slice(1)
		.split(" ");
	const letter = status.charAt(0);
	const width = letter === "R" || letter === "C" ? 3 : 2;
	const path = paths[width - 2] ?? "";
	// A link's blob is its target path, never scanned, so it is no baseline either.
	const noOld =
		NO_OBJECT.test(oldOid) || oldMode === SUBMODULE || oldMode === SYMLINK;
	const kept = letter !== "D" && newMode !== SUBMODULE;
	const target: Target | null = kept
		? {
				path,
				status: letter,
				oid,
				oldOid: noOld ? null : oldOid,
				link: newMode === SYMLINK,
			}
		: null;
	return { target, width };
};

/** The targets of `git diff --raw -z` output. */
const parseRaw = (text: string): Target[] => {
	const fields = nulFields(text);
	const targets: Target[] = [];
	let at = 0;
	while (at < fields.length) {
		const record = rawRecord(fields[at] ?? "", fields.slice(at + 1, at + 3));
		if (record.target) targets.push(record.target);
		at += record.width;
	}
	return targets;
};

/** One `ls-tree -l` record as a target, all lines new; null for a submodule. */
const treeRecord = (record: string): Target | null => {
	const tab = record.indexOf("\t");
	const [mode = "", , oid = ""] = record.slice(0, tab).split(/\s+/);
	if (mode === SUBMODULE) return null;
	return {
		path: record.slice(tab + 1),
		status: "A",
		oid,
		oldOid: null,
		link: mode === SYMLINK,
	};
};

/** Every blob tracked at the commit `rev`, all lines new (odin ratchet counts them). */
export const treeTargets = (repo: GitRepo, rev: string): Target[] => {
	const text = gitOut(
		repo,
		["ls-tree", "-r", "-z", "-l", "--end-of-options", rev],
		`cannot list the files at ${rev}`,
	);
	return nulFields(text).flatMap((record) => treeRecord(record) ?? []);
};

/** Every blob tracked at HEAD; none on an unborn HEAD. */
const allTargets = (repo: GitRepo): Target[] =>
	headIsBorn(repo) ? treeTargets(repo, "HEAD") : [];

/** The index against HEAD, or against the empty tree on an unborn HEAD. */
const stagedTargets = (repo: GitRepo): Target[] => {
	const base = headIsBorn(repo) ? "HEAD" : EMPTY_TREE;
	const args = ["diff", "--cached", ...RAW, base, "--"];
	return parseRaw(gitOut(repo, args, "cannot read the staged changes"));
};

/** The files `mode` looks at, from git alone. */
export const targetsOf = (repo: GitRepo, mode: ScanMode): Target[] => {
	if (mode.kind === "all") return allTargets(repo);
	if (mode.kind === "staged") return stagedTargets(repo);
	const args = ["diff", ...RAW, "--end-of-options", mode.spec, "--"];
	return parseRaw(gitOut(repo, args, `cannot read the range ${mode.spec}`));
};

// `A..B` or `A...B`: its far side B.
const RANGE_HEAD = /^.+?\.{2,3}(.+)$/;

/** Every path on the head side of a range or staged scan: `git ls-tree` of the range's
    far side, or `git ls-files` (the index). Never the working tree. */
export const headSidePaths = (
	repo: GitRepo,
	mode: Exclude<ScanMode, { kind: "all" }>,
): string[] => {
	if (mode.kind === "staged")
		return nulFields(gitOut(repo, ["ls-files", "-z"], "cannot list the index"));
	const head = RANGE_HEAD.exec(mode.spec)?.[1] ?? mode.spec;
	const args = ["ls-tree", "-r", "-z", "--name-only", "--end-of-options", head];
	return nulFields(gitOut(repo, args, `cannot list the files at ${head}`));
};

/** The size of each blob in `oids`; null for a missing object or one that is not a
    blob. Asked before any blob is read. */
export const blobSizes = (
	repo: GitRepo,
	oids: readonly string[],
): Map<string, number | null> => {
	const unique = [...new Set(oids)];
	if (unique.length === 0) return new Map();
	const call = {
		args: [
			"cat-file",
			"--batch-check=%(objectname) %(objecttype) %(objectsize)",
		],
		oids: unique,
		maxBuffer: 64 * 1024 * 1024,
	};
	let out: Buffer;
	try {
		out = gitBatch(repo, call);
	} catch (error) {
		throw new Error(`cannot size the blobs: ${(error as Error).message}`);
	}
	const lines = out.toString("utf-8").split("\n");
	return new Map(
		unique.map((oid, i) => {
			const [, type, size] = (lines[i] ?? "").split(" ");
			return [oid, type === "blob" ? Number(size) : null];
		}),
	);
};

/** The blob of one `git cat-file --batch` entry starting at `at` (null when it is
    missing) and where the next entry starts. */
const batchEntry = (out: Buffer, at: number) => {
	const end = out.indexOf(0x0a, at);
	const [, type, size] = out.subarray(at, end).toString("utf-8").split(" ");
	if (type !== "blob") return { blob: null, next: end + 1 };
	const bytes = Number(size);
	return {
		blob: out.subarray(end + 1, end + 1 + bytes),
		next: end + 2 + bytes,
	};
};

/** The blobs of one `git cat-file --batch` answer, in the order asked. */
const parseBatch = (out: Buffer, oids: readonly string[]) => {
	const blobs = new Map<string, Buffer | null>();
	let at = 0;
	for (const oid of oids) {
		const entry = batchEntry(out, at);
		blobs.set(oid, entry.blob);
		at = entry.next;
	}
	return blobs;
};

/** Groups of blobs whose sizes add up to at most MAX_BATCH_BYTES each. */
const batches = (blobs: readonly SizedBlob[]): SizedBlob[][] => {
	const groups: SizedBlob[][] = [];
	let bytes = Number.POSITIVE_INFINITY;
	for (const blob of blobs) {
		if (bytes + blob.size > MAX_BATCH_BYTES) {
			groups.push([]);
			bytes = 0;
		}
		groups.at(-1)?.push(blob);
		bytes += blob.size;
	}
	return groups;
};

/** The bytes of one group of blobs; every one null when git cannot read the group. */
const readGroup = (repo: GitRepo, group: readonly SizedBlob[]) => {
	const oids = group.map((blob) => blob.oid);
	const maxBuffer = group.reduce((sum, blob) => sum + blob.size + 128, 1024);
	try {
		return parseBatch(
			gitBatch(repo, { args: ["cat-file", "--batch"], oids, maxBuffer }),
			oids,
		);
	} catch {
		return new Map<string, Buffer | null>(oids.map((oid) => [oid, null]));
	}
};

/** The bytes of each blob; null for one that cannot be read. */
export const readBlobs = (
	repo: GitRepo,
	blobs: readonly SizedBlob[],
): Map<string, Buffer | null> =>
	new Map(batches(blobs).flatMap((group) => [...readGroup(repo, group)]));

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

/** The new-file lines of one hunk header's `+start[,count]`. */
const hunkLines = (start = "1", count = "1"): number[] =>
	Array.from({ length: Number(count) }, (_, i) => Number(start) + i);

/** The 1-based lines of `target`'s new blob that its diff from the old one adds; null
    when git cannot diff the two. */
export const addedLines = (
	repo: GitRepo,
	target: Target & { readonly oldOid: string },
): Set<number> | null => {
	const run = runGit(repo.top, [
		"diff",
		"--no-color",
		"--no-ext-diff",
		"--no-textconv",
		"-a",
		"-U0",
		// A user's diff.interHunkContext would fuse nearby hunks over unchanged lines.
		"--inter-hunk-context=0",
		target.oldOid,
		target.oid,
	]);
	if (!run.ok) return null;
	return new Set(
		[...run.stdout.matchAll(HUNK)].flatMap(([, start, count]) =>
			hunkLines(start, count),
		),
	);
};
