// preserve-sources.ts: the files `odin preserve` (preserve.ts) copies from one linked
// worktree, read once and judged.
//
//   worktree side   every file under `<top>/.odin/` git does not track
//                   (`git ls-files -z --others -- .odin`, ignored files included)
//   git-dir side    every file under `<git-dir>/odin/` (verdicts.jsonl, handoff.json,
//                   last-answer.json, reprove-red/)
//
// A link is never followed: on the worktree side every part of every listed path is
// checked (Git for Windows lists the files behind a junction), on the git-dir side the
// walk never enters one. Each link is skipped once, with the reason `link`. A secret
// file by name (secretPathKind, the secret-read guard's rules) or by content
// (preserve-text.ts) is skipped with its rule. Everything is sorted by side, then path.
//
// Broken (a thrown Error): git cannot list, a listed entry ending in `/` (a nested
// repository: git does not list its files), a file that cannot be read or vanished
// while read, or something on the git-dir side that is no file, folder or link.
//
// Importable: collectSources, differingPath, Collected, Entry, Skip, Worktree.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkProblem } from "../skills/_shared/link-check.mjs";
import { secretPathKind } from "../skills/_shared/source-vocab.mjs";
import { gitProblem, runGit } from "./git.ts";
import { contentSkip } from "./preserve-text.ts";

type Side = "worktree" | "git-dir";
export type Entry = {
	readonly side: Side;
	readonly path: string;
	readonly size: number;
	readonly sha256: string;
};
export type Skip = {
	readonly side: Side;
	readonly path: string;
	readonly reason: string;
};
/** A copied file with its bytes, read once. */
type Source = Entry & { readonly bytes: Buffer };
export type Collected = {
	readonly files: readonly Source[];
	readonly skipped: readonly Skip[];
};

/** The linked worktree's top level, git dir and common git dir, `/`-separated. */
export type Worktree = {
	readonly top: string;
	readonly gitDir: string;
	readonly common: string;
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** A file on disk: where it is (`abs`), which side it is on, and the path shown for it
    (repo-relative on the worktree side, `odin/...` on the git-dir side). */
type Found = {
	readonly side: Side;
	readonly abs: string;
	readonly path: string;
};

/** The bytes of `found`; a failed read is a thrown broken detail. */
const readBytes = (found: Found): Buffer => {
	try {
		return readFileSync(found.abs);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | null)?.code;
		throw new Error(
			code === "ENOENT"
				? `preserve: ${found.path} vanished while it was read`
				: `preserve: cannot read ${found.path}: ${messageOf(error)}`,
		);
	}
};

const sha256 = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

/** `found` read and judged: copied, or skipped as a secret or as binary. */
const judged = (found: Found): Source | Skip => {
	const { side, path } = found;
	const bytes = readBytes(found);
	const kind = secretPathKind(path);
	const reason = kind === null ? contentSkip(bytes) : `secret: ${kind}`;
	if (reason !== null) return { side, path, reason };
	return { side, path, size: bytes.length, sha256: sha256(bytes), bytes };
};

/** The first part of `found`'s path, from the top level of `wt` down, that is a link,
    or null. */
const linkedPart = (wt: Worktree, found: Found): string | null => {
	const parts = found.path.split("/");
	for (let end = 1; end <= parts.length; end++) {
		if (linkProblem(join(wt.top, ...parts.slice(0, end))) !== null)
			return parts.slice(0, end).join("/");
	}
	return null;
};

/** The paths git lists under `.odin/` that it does not track. */
const untrackedOdin = (wt: Worktree): Found[] => {
	const run = runGit(wt.top, ["ls-files", "-z", "--others", "--", ".odin"]);
	if (!run.ok)
		throw new Error(`preserve: git ls-files failed: ${gitProblem(run)}`);
	const listed = run.stdout.split("\0").filter(Boolean);
	const nested = listed.find((path) => path.endsWith("/"));
	if (nested !== undefined)
		throw new Error(
			`preserve: ${nested} is a nested repository; its files are not listed`,
		);
	return listed.map((path) => ({
		side: "worktree",
		abs: join(wt.top, ...path.split("/")),
		path,
	}));
};

/** The worktree side: each untracked `.odin` file judged, each link skipped once. */
const worktreeSide = (wt: Worktree): (Source | Skip)[] => {
	const links = new Set<string>();
	const out: (Source | Skip)[] = [];
	for (const found of untrackedOdin(wt)) {
		const link = linkedPart(wt, found);
		if (link === null) out.push(judged(found));
		else links.add(link);
	}
	const skippedLinks = [...links].map((path) => ({
		side: "worktree" as const,
		path,
		reason: "link",
	}));
	return [...out, ...skippedLinks];
};

/** The git-dir side at `found`, never entering a link. */
const walkGitDir = (found: Found): (Source | Skip)[] => {
	const stat = lstatSync(found.abs, { throwIfNoEntry: false });
	if (stat === undefined) return [];
	if (stat.isSymbolicLink())
		return [{ side: "git-dir", path: found.path, reason: "link" }];
	if (stat.isFile()) return [judged(found)];
	if (!stat.isDirectory())
		throw new Error(`preserve: ${found.path} is not a regular file`);
	return readdirSync(found.abs)
		.sort()
		.flatMap((name) =>
			walkGitDir({
				side: "git-dir",
				abs: join(found.abs, name),
				path: `${found.path}/${name}`,
			}),
		);
};

const order = (a: { side: Side; path: string }, b: typeof a): number =>
	a.side === b.side
		? a.path < b.path
			? -1
			: Number(a.path > b.path)
		: a.side < b.side
			? -1
			: 1;

const isSkip = (entry: Source | Skip): entry is Skip => "reason" in entry;

/** Both sides of `wt`, read and judged, sorted by side then path. */
export const collectSources = (wt: Worktree): Collected => {
	const all = [
		...walkGitDir({
			side: "git-dir",
			abs: join(wt.gitDir, "odin"),
			path: "odin",
		}),
		...worktreeSide(wt),
	];
	return {
		files: all.filter((e): e is Source => !isSkip(e)).sort(order),
		skipped: all.filter(isSkip).sort(order),
	};
};

type Listing = {
	readonly files: readonly Entry[];
	readonly skipped: readonly Skip[];
};

/** Each named path of a listing with what it holds: its size and content, or why it
    was skipped. */
const keyed = (listing: Listing): Map<string, string> =>
	new Map([
		...listing.files.map(
			(e) => [`${e.side}:${e.path}`, `${e.size}:${e.sha256}`] as const,
		),
		...listing.skipped.map(
			(s) => [`${s.side}:${s.path}`, `skipped:${s.reason}`] as const,
		),
	]);

/** The first path (`<side>:<path>`, sorted) the two listings disagree on, or null when
    they name the same files with the same content and the same skips. */
export const differingPath = (a: Listing, b: Listing): string | null => {
	const left = keyed(a);
	const right = keyed(b);
	const names = [...new Set([...left.keys(), ...right.keys()])].sort();
	return names.find((name) => left.get(name) !== right.get(name)) ?? null;
};
