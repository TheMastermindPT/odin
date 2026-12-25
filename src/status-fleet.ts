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
//             each hold their OWN `<root>/.odin/artifacts/features/<slug>/intent.md`;
//   untied    a feature that no row shows, unless every slice is accepted or done;
//   untied_briefs  an active flat brief whose `branch:` no row is on.
// A row shows a feature only when its branch is named (status-read.ts pickNamed). A row
// names only a step of its own: its feature's, leaving out finished slices and those
// built on another branch, its handoff, a flat brief that names its branch, or, when the
// `.odin/` it reads is its own, one that names none or the issue drafts. `odin board` (fleetOf) keeps plain
// status's pick, with its latest-change fallback, and who waits without the next step.
// The card is one line per worktree and a fleet line. It writes nothing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { listWorktrees, type Worktree } from "../skills/_shared/worktrees.mjs";
import type { AbsPath, Slug } from "./packet-types.ts";
import {
	contractOf,
	declaredWriteSet,
	isConcrete,
	normativeOf,
	trackedAt,
} from "./packet-writeset.ts";
import { leftOutNote, unreadNote } from "./packet-writeset-text.ts";
import {
	ARTIFACTS,
	type FeatureView,
	isApproved,
	isFinished,
	isSliceFinished,
	type SliceView,
} from "./status-artifacts.ts";
import {
	BASE_NOTE,
	type Behind,
	type Rebase,
	readBase,
	readRebase,
} from "./status-base.ts";
import { type Next, nextStep } from "./status-next.ts";
import { pickNamed, readStatus, type StatusRead } from "./status-read.ts";
import {
	type Mover,
	moverOf,
	type Waiting,
	waitingOn,
	waitingText,
} from "./status-waiting.ts";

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

/** A feature no row shows, and how to tie it to its worktree. */
type Untied = { readonly feature: string; readonly hint: string };

/** An active flat brief no row shows, and the branch it names. */
type UntiedBrief = { readonly file: string; readonly branch: string };

type Checks = {
	readonly overlaps: readonly Overlap[];
	readonly drift: readonly Drift[];
};

type AllRow = Omit<Row, "waiting_on"> & { readonly waiting_on: Mover | null };

type AllData = {
	readonly mode: "all";
	readonly worktrees: readonly AllRow[];
	readonly fleet: Checks & {
		readonly untied: readonly Untied[];
		readonly untied_briefs: readonly UntiedBrief[];
	};
	readonly lines: readonly string[];
};

/** What `odin board` reads of the fleet checks. */
export type FleetData = { readonly fleet: Checks };

/** A row, the read it came from and its open question (both null for an unknown row). */
type Read = {
	readonly row: Row;
	readonly status: StatusRead | null;
	readonly asked: ReturnType<typeof waitingOn> | null;
};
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
	asked: null,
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
		asked: waiting,
	};
};

type Pick = Parameters<typeof readStatus>[1];

const rowOf = (entry: Worktree, pick: Pick, diagnostics: string[]): Read => {
	if (entry.bare) return unknownRow(entry, "bare");
	if (entry.prunable) return unknownRow(entry, "prunable");
	try {
		return okRow(entry, readStatus(entry.path, pick), diagnostics);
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

/** The files one slice of the worktree read as `status` declares by name, and what it
    declares that is no one file (a folder, a pattern, a line not read as a file); throws
    when its file cannot be read. `left` holds all of it; `diagnostics` gets the note for
    people, behind `name`. */
export const sliceWriteSet = (
	status: { readonly home: AbsPath; readonly repo: StatusRead["repo"] },
	slice: { readonly file: SliceView["file"]; readonly id: SliceView["id"] },
	name: string,
	diagnostics: string[],
): { readonly files: string[]; readonly left: string[] } => {
	const text = readFileSync(join(status.home, slice.file), "utf-8");
	const { behaviors } = contractOf(text, slice.id);
	const tracked: string[] = [];
	const read = declaredWriteSet(
		normativeOf(text),
		behaviors,
		trackedAt(status.repo.root, [null], tracked),
	);
	const note = leftOutNote(read);
	const unread = unreadNote(read);
	if (note) diagnostics.push(`${name}: ${note}`);
	diagnostics.push(...tracked.map((one) => `${name}: ${one}`));
	return {
		files: read.paths.filter(isConcrete),
		left: [
			...read.paths.filter((path) => !isConcrete(path)),
			...(unread ? [unread] : []),
		],
	};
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
		const name = `${row.path}: write-set of ${slice.file}`;
		const { files } = sliceWriteSet(status, slice, name, diagnostics);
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

const ownIntent = (root: AbsPath, slug: Slug): string =>
	join(root, ".odin", "artifacts", "features", slug, "intent.md");

/** The features whose own intent.md differs between worktrees. */
const driftOf = (
	reads: readonly Read[],
	untied: readonly Untied[],
	diagnostics: string[],
): Drift[] => {
	const slugs = [
		...new Set([
			...reads.flatMap(({ row }) => row.feature ?? []),
			...untied.map((u) => u.feature),
		]),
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

const rowLine = (row: AllRow): string => {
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

/** How many untied features the card names; `fleet.untied` has them all. */
const MAX_UNTIED = 5;
const TIE_HINT = "record `build_branch` in its slice";

const untiedText = (untied: readonly Untied[]): string => {
	if (untied.length === 0) return "";
	return ` · features on no row: ${cappedNames(untied.map((u) => u.feature))} (${TIE_HINT})`;
};

const cappedNames = (names: readonly string[]): string => {
	const more = names.length - MAX_UNTIED;
	const rest = more > 0 ? ` and ${more} more` : "";
	return `${names.slice(0, MAX_UNTIED).join(", ")}${rest}`;
};

const untiedBriefsText = (briefs: readonly UntiedBrief[]): string =>
	briefs.length === 0
		? ""
		: ` · briefs on no row: ${cappedNames(briefs.map((b) => `${b.file} (${b.branch})`))}`;

const fleetLine = (
	rows: readonly AllRow[],
	{ overlaps, drift, untied, untied_briefs }: AllData["fleet"],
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
	return `fleet: ${rows.length} worktrees · write-set overlaps: ${over} · brief drift: ${drifted}${untiedText(untied)}${untiedBriefsText(untied_briefs)} · ${BASE_NOTE}`;
};

/** The features no row shows, by name; a copy any worktree sees unfinished counts. */
const untiedOf = (reads: readonly Read[]): Untied[] => {
	const shown = new Set(reads.map(({ row }) => row.feature));
	const slugs = reads.flatMap(({ status }) => {
		const features = status?.picked.features ?? [];
		return "status" in features
			? []
			: features.filter((f) => !isFinished(f)).map((f) => f.slug);
	});
	return [...new Set(slugs)]
		.filter((slug) => !shown.has(slug))
		.sort()
		.map((feature) => ({ feature, hint: TIE_HINT }));
};

/** The slices of the row's feature that may be built here: none that names another
    branch. */
const slicesHere = ({ picked, repo }: StatusRead): readonly SliceView[] =>
	(picked.current?.slices ?? []).filter(
		({ build_branch: on }) => on === undefined || on === repo.facts.branch,
	);

/** The row's feature with only the slices left to do here; whole when all of it is
    finished, and null when only slices of other branches are left. */
const featureLeft = (read: StatusRead): FeatureView | null => {
	const feature = read.picked.current;
	if (feature === null || feature.intent === null) return feature;
	if (isFinished(feature)) return feature;
	const slices = slicesHere(read).filter((s) => !isSliceFinished(s));
	const isDone = feature.slices.length > 0 && slices.length === 0;
	return isDone && isApproved(feature.intent.approval)
		? null
		: { ...feature, slices };
};

/** A row's next step, its own only (see the header); null when its feature cannot be
    told. */
const nextOf = (read: StatusRead): Next | null => {
	const { picked, observed, home, repo } = read;
	if (picked.untold?.length) return null;
	return nextStep({
		...observed,
		feature: featureLeft(read),
		broken: brokenHere(read),
		briefs: briefsHere(read),
		...(home === repo.root ? {} : { drafts: 0 }),
	});
};

/** The broken parts that are a row's own: none of another feature or brief. */
const brokenHere = (read: StatusRead) => {
	const { picked, observed, home, repo } = read;
	const others = home === repo.root ? `${ARTIFACTS}/features/` : ARTIFACTS;
	const own = picked.current?.path;
	const files = new Set([own, ...briefsHere(read).map(({ file }) => file)]);
	return observed.broken.filter(
		({ target }) =>
			!target.startsWith(others) ||
			files.has(target) ||
			target.startsWith(`${own}/`),
	);
};

/** The active flat briefs of a row: those naming its branch, and in the worktree whose
    `.odin/` holds them also those naming none. */
const briefsHere = ({ observed, home, repo, briefBranches }: StatusRead) =>
	home === repo.root
		? observed.briefs
		: observed.briefs.filter(({ file }) => briefBranches.has(file));

/** The active flat briefs that name a branch and are on no row, by file. */
const untiedBriefsOf = (reads: readonly Read[]): UntiedBrief[] => {
	const all = reads.flatMap(({ status }) => status ?? []);
	const shown = new Set(all.flatMap(briefsHere).map(({ file }) => file));
	const named = all.flatMap(({ parts, briefBranches }) =>
		"status" in parts.briefs
			? []
			: parts.briefs.active.flatMap(({ file }): [string, string][] => {
					const branch = briefBranches.get(file);
					return branch === undefined || shown.has(file)
						? []
						: [[file, branch]];
				}),
	);
	return [...new Map(named)]
		.map(([file, branch]) => ({ file, branch }))
		.sort((a, b) => a.file.localeCompare(b.file));
};

const allRowOf = (read: Read): AllRow => {
	const { row, status, asked } = read;
	if (status === null || asked === null) return row;
	const next = nextOf(status);
	const waiting_on = moverOf({
		asked,
		handoff: status.parts.handoff,
		slices: slicesHere(status),
		next,
		untold: status.picked.untold ?? [],
	});
	return { ...row, next, waiting_on };
};

/** Every worktree of the repository at `cwd`, its feature picked by `pick`. */
const readsOf = (cwd: AbsPath, diagnostics: string[], pick?: Pick): Read[] =>
	listWorktrees(realPosix(cwd)).map((entry) => rowOf(entry, pick, diagnostics));

const checksOf = (
	reads: readonly Read[],
	untied: readonly Untied[],
	diagnostics: string[],
): Checks => {
	const sets = reads.flatMap((read) => writeSetOf(read, diagnostics) ?? []);
	return {
		overlaps: overlapsOf(sets),
		drift: driftOf(reads, untied, diagnostics),
	};
};

/** The fleet as `odin board` reads it (board-read.ts): each row and its read (null for
    an unknown row), the fleet checks and the diagnostics. */
export const fleetOf = (
	cwd: AbsPath,
): {
	data: FleetData;
	diagnostics: readonly string[];
	reads: readonly FleetRead[];
} => {
	const diagnostics: string[] = [];
	const reads = readsOf(cwd, diagnostics);
	const fleet = checksOf(reads, [], diagnostics);
	return { data: { fleet }, diagnostics: [...new Set(diagnostics)], reads };
};

/** `odin status --all` from the worktree at `cwd`: its data and diagnostics. */
export const readFleet = (
	cwd: AbsPath,
): { data: AllData; diagnostics: readonly string[] } => {
	const diagnostics: string[] = [];
	const reads = readsOf(cwd, diagnostics, pickNamed);
	const untied = untiedOf(reads);
	const fleet = {
		...checksOf(reads, untied, diagnostics),
		untied,
		untied_briefs: untiedBriefsOf(reads),
	};
	const worktrees = reads.map(allRowOf);
	const lines = [...worktrees.map(rowLine), fleetLine(worktrees, fleet)];
	return {
		data: { mode: "all", worktrees, fleet, lines },
		diagnostics: [...new Set(diagnostics)],
	};
};
