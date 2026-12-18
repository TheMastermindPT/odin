// preserve.ts: `odin preserve [--worktree <path>] [--max-mb <n>] [--remove]`, which
// copies a linked worktree's evidence where `git worktree remove` cannot reach it: its
// untracked `.odin/` files and its git-dir `odin/` files (preserve-sources.ts), into
// `<git-common-dir>/odin/preserved/<wt-id>/` (preserve-store.ts, `<wt-id>` the
// cycleShardId of its top level, as the cycle and proof shards). A judging command.
//
// Each run writes the copies a good one is missing for, then a new snapshot unless the
// newest one already names the same files, content and skips (`unchanged`), then reads
// every copy the snapshot names back from disk. Secret files are never copied when a
// rule recognises them; binary files are skipped too; links are never followed. The
// copied bytes are held to a budget (`--max-mb`, default 200): over it is broken, never
// a partial copy. Sizes are checked before a byte is read, a secret file by name counts
// toward nothing, and one file over 2 GiB gets the budget message. One run at a time per
// store (preserve-lock.ts takeLock).
//
// `--remove` then removes the worktree, only when all of these hold, else it is broken
// and the snapshot stays: the verdict is acceptable (no snapshot was unreadable), the
// sources read again equal the snapshot, the worktree is not the current directory,
// git's refusals (lock, submodule, modified or untracked files) hold neither before nor
// after that second read, and preserve-remove.ts deletes the worktree and its git dir
// itself, never following a link (each link removed itself, never its target), then
// runs `git worktree prune`. A delete stopped part way is broken and says what remains.
//
//   acceptable   copied (or unchanged) and read back; removed when asked
//   uncertain    a snapshot that does not parse was set aside (exit 0, never removes)
//   broken       exit 2: a bad call, not a linked worktree, the main worktree, a link on
//                the store's path, a nested repository, an unreadable source, over the
//                budget, a copy that cannot be written or read back, or a refused removal
//
// Importable: preserveCommand, runPreserve, PreserveAt.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitProblem, runGit } from "./git.ts";
import { takeLock } from "./preserve-lock.ts";
import { arrivedOf, deleteWorktree, refusalOf } from "./preserve-remove.ts";
import {
	clearRemoval,
	markRemoval,
	type Removing,
	removalOf,
} from "./preserve-resume.ts";
import {
	type Collected,
	collectSources,
	differingPath,
	type Listed,
	listSources,
	readSources,
	type Skip,
	type Worktree,
} from "./preserve-sources.ts";
import {
	newestSnapshot,
	openStore,
	type Snapshot,
	type Store,
	sweepLeftovers,
	verifyCopies,
	writeCopies,
	writeSnapshot,
} from "./preserve-store.ts";
import { NOT_RECOGNISED } from "./preserve-text.ts";
import { pluginVersion } from "./proof-log.ts";

const USAGE = "odin preserve [--worktree <path>] [--max-mb <n>] [--remove]";
const DEFAULT_MB = 200;
const MIB = 1_048_576;
// readFileSync's limit for one file.
const MAX_FILE_BYTES = 2 ** 31 - 1;
const WHOLE = /^\d+$/;
const SECRET_NOTE = "secret files are never copied when a rule recognises them";

const SIDES = ["worktree", "git-dir"] as const;
const DATA_SCHEMA = schema.object({
	status: schema.oneOfValues(["written", "unchanged"]),
	worktree: schema.string(),
	snapshot: schema.string(),
	files: schema.integer(),
	bytes: schema.integer(),
	skipped: schema.array(
		schema.object({
			side: schema.oneOfValues(SIDES),
			path: schema.string(),
			reason: schema.string(),
		}),
	),
	removed: schema.boolean(),
	links_removed: schema.array(schema.string()),
	not_recognised: schema.string(),
});

/** Where `odin preserve` runs: the folder and the clock, and seams the tests use: a
    change between the copies and their read-back, a change between the snapshot and the
    removal's second read, and a lower one-file limit. */
export type PreserveAt = {
	readonly cwd: string;
	readonly now: () => number;
	readonly afterCopies?: () => void;
	readonly beforeRecheck?: () => void;
	readonly beforeRmdir?: (rel: string, side: "worktree" | "git-dir") => void;
	readonly maxFileBytes?: number;
};

/** The parsed options of one call. */
type Options = {
	readonly worktree?: string | undefined;
	readonly "max-mb"?: string | undefined;
	readonly remove?: boolean | undefined;
};

const mbOf = (options: Options): number => {
	const value = options["max-mb"];
	if (value === undefined) return DEFAULT_MB;
	if (!WHOLE.test(value) || Number(value) < 1)
		throw new UsageError(
			`--max-mb takes a whole number of MiB, at least 1: ${value}`,
		);
	return Number(value);
};

/** A path as compared: `/`-separated, lower-cased on win32 (one folder there). */
const keyOf = (path: string): string => {
	const real = realPosix(path);
	return process.platform === "win32" ? real.toLowerCase() : real;
};

/** git's top level, git dir and common git dir for `target`, or a thrown broken
    detail. */
const gitPlaces = (target: string): Worktree => {
	const run = runGit(target, [
		"rev-parse",
		"--path-format=absolute",
		"--show-toplevel",
		"--git-dir",
		"--git-common-dir",
	]);
	const lines = run.stdout.trim().split(/\r?\n/);
	if (!run.ok || lines.length !== 3)
		throw new Error(
			`preserve: ${target} is not a worktree: ${gitProblem(run)}`,
		);
	const [top, gitDir, common] = lines.map((line) => realPosix(line.trim()));
	return { top, gitDir, common } as Worktree;
};

/** The linked worktree at `target`; anything else is a thrown broken detail. */
const resolveWorktree = (target: string): Worktree => {
	if (!existsSync(target))
		throw new Error(`preserve: ${target} is not a worktree (no such folder)`);
	const wt = gitPlaces(target);
	if (keyOf(wt.gitDir) === keyOf(wt.common))
		throw new Error(
			"preserve: the main worktree is never preserved or removed",
		);
	return wt;
};

/** The worktree's branch and HEAD commit, each null when git has none. */
const branchAndHead = (
	wt: Worktree,
): { readonly branch: string | null; readonly head: string | null } => {
	const value = (run: ReturnType<typeof runGit>): string | null =>
		run.ok && run.stdout.trim() !== "" ? run.stdout.trim() : null;
	return {
		branch: value(runGit(wt.top, ["symbolic-ref", "--short", "-q", "HEAD"])),
		head: value(runGit(wt.top, ["rev-parse", "-q", "--verify", "HEAD"])),
	};
};

const snapshotOf = (
	wt: Worktree,
	collected: Collected,
	when: Date,
): Snapshot => ({
	schema: 1,
	odin: pluginVersion(),
	at: when.toISOString(),
	worktree: wt.top,
	...branchAndHead(wt),
	git_dir: wt.gitDir,
	files: collected.files.map(({ side, path, size, sha256 }) => ({
		side,
		path,
		size,
		sha256,
	})),
	skipped: collected.skipped,
});

/** What one run stored: the snapshot standing for the current state, read back. */
type Stored = {
	readonly name: string;
	readonly snapshot: Snapshot;
	readonly written: boolean;
	readonly uncertain: boolean;
	readonly diagnostics: readonly string[];
};

/** What one run works on: the worktree, its store, its sources read once, and the
    test seam run between the copies and their read-back. */
type Work = {
	readonly wt: Worktree;
	readonly place: Store;
	readonly collected: Collected;
	readonly afterCopies: (() => void) | undefined;
};

/** Copies, the snapshot (new or unchanged), and every copy it names read back. */
const store = (work: Work, when: Date): Stored => {
	const { wt, place, collected } = work;
	const swept = sweepLeftovers(place, when);
	const rewritten = writeCopies(place, collected);
	const newest = newestSnapshot(place);
	const fresh = snapshotOf(wt, collected, when);
	const kept =
		newest.found !== null &&
		differingPath(newest.found.snapshot, fresh) === null
			? newest.found
			: null;
	const name = kept?.name ?? writeSnapshot(place, fresh);
	const snapshot = kept?.snapshot ?? fresh;
	work.afterCopies?.();
	verifyCopies(place, snapshot.files);
	return {
		name,
		snapshot,
		written: kept === null,
		uncertain: newest.diagnostics.length > 0,
		diagnostics: [...swept, ...rewritten, ...newest.diagnostics],
	};
};

/** True when `cwd` is the top level of `wt` or inside it. */
const isInside = (cwd: string, wt: Worktree): boolean => {
	const here = keyOf(cwd);
	const root = keyOf(wt.top);
	return here === root || here.startsWith(`${root}/`);
};

/** Why the removal stops before anything is deleted: an unreadable snapshot, one of
    git's refusals, or a source changed since the snapshot (git's refusals checked
    again after that second read); null when the delete may go ahead. */
/** Why `wt` must not be deleted now, or null: git's refusals, or, once its `.git`
    file is gone, entries outside `.odin/` that arrived after the removal started. */
const refusedNow = (
	{ wt, started }: { readonly wt: Worktree; readonly started: boolean },
	stored: Stored,
): string | null => {
	const kept = `the preserved snapshot ${stored.name} is kept`;
	const why = refusalOf(wt, started);
	if (why !== null)
		return `preserve: git worktree remove refused: ${why}; ${kept}`;
	const arrived = arrivedOf(wt);
	return arrived.length > 0
		? `preserve: ${arrived.join(", ")} arrived after the removal started; nothing is deleted; move ${arrived.length > 1 ? "them" : "it"} out of ${wt.top} and run again; ${kept}`
		: null;
};

const stopBefore = (
	{ wt, started }: { readonly wt: Worktree; readonly started: boolean },
	stored: Stored,
	at: PreserveAt,
): string | null => {
	if (stored.uncertain)
		return "preserve: a snapshot was unreadable and set aside; run again before removing";
	const first = refusedNow({ wt, started }, stored);
	if (first !== null) return first;
	at.beforeRecheck?.();
	const changed = differingPath(stored.snapshot, collectSources(wt));
	if (changed !== null)
		return `preserve: ${changed.slice(changed.indexOf(":") + 1)} changed after it was preserved; run again`;
	return refusedNow({ wt, started }, stored);
};

/** Removes the worktree once every condition holds (see the header): the links
    removed on the way, or why not. */
const removeAfter = (
	{
		wt,
		place,
		started,
	}: {
		readonly wt: Worktree;
		readonly place: Store;
		readonly started: boolean;
	},
	stored: Stored,
	at: PreserveAt,
): { readonly links: readonly string[] } | { readonly refused: string } => {
	const stop = stopBefore({ wt, started }, stored, at);
	if (stop !== null) return { refused: stop };
	markRemoval(place, { wt, snapshot: stored.name });
	return deleted({ wt, place }, stored.name, at);
};

/** Runs the delete (preserve-remove.ts) and clears the removal marker once git has
    pruned the worktree: the links removed, or why it stopped. */
const deleted = (
	{ wt, place }: { readonly wt: Worktree; readonly place: Store },
	snapshot: string,
	at: PreserveAt,
): { readonly links: readonly string[] } | { readonly refused: string } => {
	const removal = deleteWorktree(wt, {
		cwd: at.cwd,
		beforeRmdir: at.beforeRmdir,
	});
	if (!removal.removed)
		return {
			refused: `preserve: ${removal.why} and the preserved snapshot ${snapshot} is kept`,
		};
	clearRemoval(place);
	return { links: removal.links };
};

const isSecret = (skip: Skip): boolean => skip.reason.startsWith("secret: ");

/** Where the snapshot is, whether the worktree was removed, whether that finished a
    removal started earlier, and whether its `.git` file was already gone. */
type Done = {
	readonly path: string;
	readonly removed: boolean;
	readonly finished: boolean;
	readonly gone: boolean;
};

const summaryOf = (stored: Stored, done: Done): string => {
	const { files, skipped } = stored.snapshot;
	const verb = stored.written ? "to" : "unchanged in";
	return [
		`preserve: ${files.length} files ${verb} ${done.path}`,
		...(done.removed ? ["worktree removed"] : []),
		...(skipped.length ? [`${skipped.length} skipped`] : []),
		...(skipped.some(isSecret) ? [SECRET_NOTE] : []),
		...(done.finished ? ["a removal started earlier is finished"] : []),
		...(done.gone
			? [
					"its .git file was already gone, so what remained was deleted and git worktree prune ran",
				]
			: []),
	].join("; ");
};

/** One call: the worktree, the byte budget, and whether to remove it after. */
type Call = {
	readonly wt: Worktree;
	readonly budget: number;
	readonly remove: boolean;
	readonly started: boolean;
};

/** What `args` ask for: the path, the byte budget, and whether to remove. */
type Asked = {
	readonly target: string;
	readonly budget: number;
	readonly remove: boolean;
};

/** The call `args` make at `at`; a bad call is a thrown usage error. */
const askedOf = (args: readonly string[], at: PreserveAt): Asked => {
	const { positionals, values } = parseCall(args, {
		worktree: { type: "string" },
		"max-mb": { type: "string" },
		remove: { type: "boolean" },
	});
	requirePositionals(positionals, 0, "nothing");
	return {
		target: values.worktree ?? at.cwd,
		budget: mbOf(values),
		remove: values.remove === true,
	};
};

/** A removal of the current directory is thrown broken before anything is touched. */
const refuseHere = (asked: Asked, wt: Worktree, at: PreserveAt): void => {
	if (asked.remove && isInside(at.cwd, wt))
		throw new Error(
			"preserve: the worktree is the current directory; run from another checkout",
		);
};

/** The common git dir of the repository at `cwd`, or null outside one. */
const commonAt = (cwd: string): string | null => {
	const run = runGit(cwd, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	return run.ok ? realPosix(run.stdout.trim()) : null;
};

/** The removal of the worktree at `target` that the store of `cwd`'s repository
    records as started and not finished, or null. */
const interruptedAt = (target: string, cwd: string): Removing | null => {
	const common = commonAt(cwd);
	if (common === null) return null;
	const removing = removalOf(openStore({ common, wtId: cycleShardId(target) }));
	return removing !== null && keyOf(removing.wt.top) === keyOf(target)
		? removing
		: null;
};

const mib = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`;

/** The bytes `listed` would read, checked before any is: one file over the one-file
    limit, or the total over the call's budget, is thrown broken. */
const withinBudget = (listed: Listed, call: Call, at: PreserveAt): number => {
	const limit = at.maxFileBytes ?? MAX_FILE_BYTES;
	const huge = listed.found.find((f) => f.size > limit);
	if (huge !== undefined)
		throw new Error(
			`preserve: ${huge.path} is ${mib(huge.size)}, over the one-file limit of ${mib(limit)}; it cannot be copied`,
		);
	const bytes = listed.found.reduce((sum, f) => sum + f.size, 0);
	if (bytes > call.budget * MIB)
		throw new Error(
			`preserve: ${mib(bytes)} is over the ${call.budget} MiB budget; pass --max-mb to raise it`,
		);
	return bytes;
};

/** The note a run without `--remove` gives when a removal was started earlier. */
const unfinishedNote = (call: Call): string[] =>
	call.started && !call.remove
		? [
				`preserve: a removal of ${call.wt.top} was started and not finished; run with --remove to finish it`,
			]
		: [];

/** The result data of one finished call. */
const dataOf = (
	run: { readonly call: Call; readonly stored: Stored; readonly ended: Done },
	moved: { readonly bytes: number; readonly links: readonly string[] },
) => ({
	status: run.stored.written ? "written" : "unchanged",
	worktree: run.call.wt.top,
	snapshot: run.ended.path,
	files: run.stored.snapshot.files.length,
	bytes: moved.bytes,
	skipped: run.stored.snapshot.skipped,
	removed: run.call.remove,
	links_removed: moved.links,
	not_recognised: NOT_RECOGNISED,
});

/** The copies and snapshot of one call, under the store's lock, then the removal
    when asked. */
const preserveLocked = (
	call: Call,
	place: Store,
	at: PreserveAt,
): CommandResult => {
	const { wt, remove, started } = call;
	const gone = !existsSync(join(wt.top, ".git"));
	const listed = listSources(wt);
	const bytes = withinBudget(listed, call, at);
	const when = new Date(at.now());
	const lock = takeLock(place, when);
	try {
		const collected = readSources(listed);
		const work = { wt, place, collected, afterCopies: at.afterCopies };
		const stored = store(work, when);
		const diagnostics = [
			...lock.diagnostics,
			...stored.diagnostics,
			...unfinishedNote(call),
		];
		const done = remove
			? removeAfter({ wt, place, started }, stored, at)
			: { links: [] };
		if ("refused" in done)
			return { status: "broken", summary: done.refused, diagnostics };
		const path = `${place.snapshots}/${stored.name}`;
		const ended = {
			path,
			removed: remove,
			finished: remove && started,
			gone: remove && gone,
		};
		return {
			status: "ok",
			exitCode: 0,
			verdict: stored.uncertain ? "uncertain" : "acceptable",
			summary: summaryOf(stored, ended),
			data: dataOf({ call, stored, ended }, { bytes, links: done.links }),
			diagnostics,
		};
	} finally {
		lock.release();
	}
};

/** The worktree a call names: git's answer while its `.git` file exists, or, once
    a removal stopped after deleting that file, the paths the removal marker kept
    (preserve-resume.ts); with whether a removal was started. The marker never skips
    a step: every run lists, copies, reads back, checks and deletes the same way. */
const locate = (
	asked: Asked,
	at: PreserveAt,
): { readonly wt: Worktree; readonly started: boolean } => {
	const target = realPosix(resolve(at.cwd, asked.target));
	const started = interruptedAt(target, at.cwd);
	if (started !== null && !existsSync(join(started.wt.top, ".git")))
		return { wt: started.wt, started: true };
	return { wt: resolveWorktree(asked.target), started: started !== null };
};

const preserve = (args: readonly string[], at: PreserveAt): CommandResult => {
	const asked = askedOf(args, at);
	const { wt, started } = locate(asked, at);
	refuseHere(asked, wt, at);
	const place = openStore({ common: wt.common, wtId: cycleShardId(wt.top) });
	return preserveLocked(
		{ wt, budget: asked.budget, remove: asked.remove, started },
		place,
		at,
	);
};

/** `odin preserve ...args` at `at`: the result; never throws. */
export const runPreserve = (
	args: readonly string[],
	at: PreserveAt,
): CommandResult => {
	try {
		return preserve(args, at);
	} catch (error) {
		return brokenResult(error, USAGE);
	}
};

export const preserveCommand: Command = {
	name: "preserve",
	summary:
		"Copy a linked worktree's untracked .odin files and git-dir odin files to the common git dir (never secret files a rule recognises, never through a link), read the copies back, and with --remove then remove the worktree.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => runPreserve(args, { cwd, now: Date.now }),
};
