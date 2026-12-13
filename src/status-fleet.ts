// status-fleet.ts — `odin status --all`: one row per worktree `git worktree list` names
// (skills/_shared/worktrees.mjs), never one left out, each read by plain status's own
// pipeline (status.ts readStatus, home per status-home.ts) at that worktree:
//   { path, branch, head, feature, next, waiting_on, behind_base, rebase, dirty, state }
// `state` is `ok`, or `unknown (bare)`, `unknown (prunable)` or `unknown (<why>)` for a
// worktree that cannot be read (its other parts then null). Each read row's own read
// diagnostics (plain status's) are kept, prefixed with its path. Then the fleet checks:
//   overlaps  two worktrees whose current feature is picked by their branch
//             (`current_by: "branch"`) and whose active slices (the pending handoff's
//             slice, else the one built on that branch, else the last) declare one concrete file in both write-sets
//             (packet-writeset.ts declaredWriteSet + isConcrete);
//   drift     a feature whose `intent.md` differs (contentHashOf) between worktrees that
//             each hold their OWN `<root>/.odin/artifacts/features/<slug>/intent.md`.
// The card is one line per worktree and a fleet line. It writes nothing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { contentHashOf } from "../skills/_shared/validate-artifact.mjs";
import { listWorktrees, type Worktree } from "../skills/_shared/worktrees.mjs";
import {
	contractOf,
	declaredWriteSet,
	isConcrete,
	normativeOf,
	trackedAt,
} from "./packet-writeset.ts";
import { leftOutNote } from "./packet-writeset-text.ts";
import {
	BASE_NOTE,
	type Behind,
	type Rebase,
	readBase,
	readRebase,
} from "./status-base.ts";
import type { Next } from "./status-next.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { type Waiting, waitingOn, waitingText } from "./status-waiting.ts";

type Row = {
	readonly path: string;
	readonly branch: string | null;
	/** The short sha, null when unborn or unknown. */
	readonly head: string | null;
	readonly feature: string | null;
	readonly next: Next | null;
	readonly waiting_on: Waiting | null;
	readonly behind_base: Behind | null;
	readonly rebase: Rebase | null;
	readonly dirty: {
		readonly changed: number;
		readonly untracked: number;
	} | null;
	readonly state: string;
};

type Overlap = {
	readonly worktrees: readonly [string, string];
	readonly slices: readonly [string, string];
	readonly paths: readonly string[];
};

type Drift = {
	readonly feature: string;
	readonly worktrees: readonly string[];
};

export type FleetData = {
	readonly mode: "all";
	readonly worktrees: readonly Row[];
	readonly fleet: {
		readonly overlaps: readonly Overlap[];
		readonly drift: readonly Drift[];
	};
	readonly lines: readonly string[];
};

/** A row and the read it came from (null for an unknown row). */
type Read = { readonly row: Row; readonly status: StatusRead | null };
export type FleetRead = Read;
export type FleetRow = Row;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const unknownRow = (entry: Worktree, why: string): Read => ({
	row: {
		path: entry.path,
		branch: entry.branch,
		head: entry.head === null ? null : entry.head.slice(0, 7),
		feature: null,
		next: null,
		waiting_on: null,
		behind_base: null,
		rebase: null,
		dirty: null,
		state: `unknown (${why})`,
	},
	status: null,
});

const okRow = (
	entry: Worktree,
	read: StatusRead,
	diagnostics: string[],
): Read => {
	const { repo, parts, picked } = read;
	const head = parts.git.head;
	const at = { root: repo.root, born: head.status === "ok" };
	const base = readBase(at);
	const waiting = waitingOn({
		worktree: entry.path,
		branch: parts.git.branch,
		commonDir: repo.commonDir,
		handoff: parts.handoff,
		next: parts.next,
	});
	diagnostics.push(
		...read.diagnostics.map((d) => `${entry.path}: ${d}`),
		...waiting.diagnostics,
	);
	return {
		row: {
			path: entry.path,
			branch: parts.git.branch,
			head: head.status === "ok" ? head.sha : null,
			feature: picked.current?.slug ?? null,
			next: parts.next,
			waiting_on: waiting.waiting,
			behind_base: base.behind,
			rebase: readRebase(at, base),
			dirty: { changed: parts.git.changed, untracked: parts.git.untracked },
			state: "ok",
		},
		status: read,
	};
};

const rowOf = (entry: Worktree, diagnostics: string[]): Read => {
	if (entry.bare) return unknownRow(entry, "bare");
	if (entry.prunable) return unknownRow(entry, "prunable");
	try {
		return okRow(entry, readStatus(entry.path), diagnostics);
	} catch (error) {
		return unknownRow(entry, messageOf(error).split("\n")[0] ?? "unreadable");
	}
};

/** The active slice of a branch-owned feature: the pending handoff's, else the last one
    built on this branch, else the last when it records no build branch (one built on
    another branch is that worktree's, never compared with itself here). */
const activeSlice = (read: StatusRead) => {
	const feature = read.picked.current;
	if (feature === null || read.picked.currentBy !== "branch") return null;
	const { handoff, git } = read.parts;
	const handed =
		handoff.status === "pending" && handoff.slice !== null
			? feature.slices.find((s) => s.id === handoff.slice)
			: undefined;
	if (handed) return handed;
	const here = feature.slices.findLast((s) => s.build_branch === git.branch);
	if (here) return here;
	const last = feature.slices.at(-1);
	return last?.build_branch === undefined ? (last ?? null) : null;
};

type WriteSet = {
	readonly path: string;
	readonly slice: string;
	readonly files: ReadonlySet<string>;
};

/** The concrete write-set of the row's active slice, or null without one. */
const writeSetOf = (
	{ row, status }: Read,
	diagnostics: string[],
): WriteSet | null => {
	if (status === null) return null;
	const slice = activeSlice(status);
	if (slice === null) return null;
	try {
		const text = readFileSync(join(status.home, slice.file), "utf-8");
		const { behaviors } = contractOf(text, slice.id);
		const name = `${row.path}: write-set of ${slice.file}`;
		const tracked: string[] = [];
		const read = declaredWriteSet(
			normativeOf(text),
			behaviors,
			trackedAt(status.repo.root, [null], tracked),
		);
		const left = leftOutNote(read);
		if (left) diagnostics.push(`${name}: ${left}`);
		diagnostics.push(...tracked.map((note) => `${name}: ${note}`));
		const files = read.paths.filter(isConcrete);
		return { path: row.path, slice: slice.file, files: new Set(files) };
	} catch (error) {
		diagnostics.push(
			`${row.path}: write-set of ${slice.file} unreadable: ${messageOf(error)}`,
		);
		return null;
	}
};

const overlapsOf = (sets: readonly WriteSet[]): Overlap[] =>
	sets.flatMap((one, i) =>
		sets.slice(i + 1).flatMap((two): Overlap[] => {
			const paths = [...one.files].filter((f) => two.files.has(f)).sort();
			return paths.length > 0
				? [
						{
							worktrees: [one.path, two.path],
							slices: [one.slice, two.slice],
							paths,
						},
					]
				: [];
		}),
	);

const ownIntent = (root: string, slug: string): string =>
	join(root, ".odin", "artifacts", "features", slug, "intent.md");

/** The features whose own intent.md differs between worktrees. */
const driftOf = (reads: readonly Read[], diagnostics: string[]): Drift[] => {
	const slugs = [
		...new Set(
			reads.flatMap(({ status }) =>
				status?.picked.current ? [status.picked.current.slug] : [],
			),
		),
	].sort();
	return slugs.flatMap((slug): Drift[] => {
		const hashes = new Map<string, string>();
		for (const { row, status } of reads) {
			if (status === null) continue;
			const file = ownIntent(status.repo.root, slug);
			if (!existsSync(file)) continue;
			try {
				hashes.set(row.path, contentHashOf(readFileSync(file, "utf-8")));
			} catch (error) {
				diagnostics.push(`${file}: unreadable: ${messageOf(error)}`);
			}
		}
		return new Set(hashes.values()).size > 1
			? [{ feature: slug, worktrees: [...hashes.keys()] }]
			: [];
	});
};

const behindText = (behind: Behind | null): string => {
	if (behind === null) return "";
	return behind.status === "ok"
		? ` · behind ${behind.ref} by ${behind.behind}`
		: ` · behind ${behind.ref ?? "base"} unknown (${behind.reason})`;
};

const rebaseText = (rebase: Rebase | null): string => {
	if (rebase === null) return "";
	if (rebase.status === "blocked")
		return ` · rebase blocked (${rebase.files.join(", ")})`;
	return ` · rebase ${rebase.status}`;
};

const rowLine = (row: Row): string => {
	const at = `${row.branch ?? "(no branch)"} @ ${row.head ?? "no commit"}`;
	if (row.state !== "ok") return `${row.path}: ${at} · ${row.state}`;
	const dirty = row.dirty
		? row.dirty.changed + row.dirty.untracked === 0
			? "clean"
			: `${row.dirty.changed} changed, ${row.dirty.untracked} untracked`
		: "";
	return [
		`${row.path}: ${at} · ${dirty}`,
		` · feature ${row.feature ?? "none"}`,
		` · next ${row.next?.action ?? "unknown"}`,
		` · waiting on ${row.waiting_on ? waitingText(row.waiting_on) : "unknown"}`,
		behindText(row.behind_base),
		rebaseText(row.rebase),
	].join("");
};

const fleetLine = (
	rows: readonly Row[],
	overlaps: readonly Overlap[],
	drift: readonly Drift[],
): string => {
	const over =
		overlaps.length === 0
			? "none"
			: overlaps
					.map(
						(o) =>
							`${o.worktrees[0]} and ${o.worktrees[1]} overlap: ${o.paths.join(", ")}`,
					)
					.join("; ");
	const drifted =
		drift.length === 0
			? "none"
			: drift
					.map((d) => `${d.feature} (${d.worktrees.length} worktrees)`)
					.join(", ");
	return `fleet: ${rows.length} worktrees · write-set overlaps: ${over} · brief drift: ${drifted} · ${BASE_NOTE}`;
};

/** `odin status --all` from the worktree at `cwd`: its data and diagnostics, and each
    row's read (null for an unknown row), for `odin board` (board-read.ts). */
export const fleetOf = (
	cwd: string,
): {
	data: FleetData;
	diagnostics: readonly string[];
	reads: readonly FleetRead[];
} => {
	const diagnostics: string[] = [];
	const reads = listWorktrees(realPosix(cwd)).map((entry) =>
		rowOf(entry, diagnostics),
	);
	const sets = reads.flatMap((read) => {
		const set = writeSetOf(read, diagnostics);
		return set ? [set] : [];
	});
	const overlaps = overlapsOf(sets);
	const drift = driftOf(reads, diagnostics);
	const rows = reads.map((r) => r.row);
	return {
		data: {
			mode: "all",
			worktrees: rows,
			fleet: { overlaps, drift },
			lines: [...rows.map(rowLine), fleetLine(rows, overlaps, drift)],
		},
		diagnostics: [...new Set(diagnostics)],
		reads,
	};
};

/** `odin status --all` from the worktree at `cwd`: its data and diagnostics. */
export const readFleet = (
	cwd: string,
): { data: FleetData; diagnostics: readonly string[] } => {
	const { data, diagnostics } = fleetOf(cwd);
	return { data, diagnostics };
};
