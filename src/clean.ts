// clean.ts: `odin clean [--apply] [--older-than <hours>]`, the sweep of orphaned Odin
// clutter. A judging command: an ok run is verdict acceptable, exit 0; a call that cannot
// run (not a git repository, a bad flag) is broken, exit 2.
//
// It looks in exactly these places, and only at entries of these kinds:
//   cross-run      <git-common-dir>/odin/cross/<id>/       (cross-worktree.ts)
//   evidence-run   <git-common-dir>/odin/evidence/<id>/    (cross-worktree.ts)
//   seen-session   <git-common-dir>/odin/guidance-seen/<32 hex>/  (hooks/_guidance-seen.mjs)
//   patch          <git-common-dir>/odin/patches/<12 hex>-<12 hex>/  (call-context.ts)
//   temp           folders directly in the temporary folder named by an Odin prefix
//                  (skills/_shared/odin-temp.mjs)
// Anything else (the worktree's .odin/, the cycle log, the last answer, issue drafts,
// `odin preserve`'s copies under `odin/preserved/`, a name of no kind) is never read
// past its name. An entry is orphaned when the newest
// mtime of the folder and its direct children is older than `--older-than` hours
// (default 24, at least 1, so nothing touched within the last hour). A run folder whose
// owner.json names a live pid on this host (cross-worktree.ts runIsLive) is never
// orphaned, however old: it is kept with the reason `running`. A link (a symlink
// or a junction) is never followed: it is kept with the reason `link`, and so is a place
// whose `odin` or kind folder is one.
//
// A read that fails is caught per entry, in the scan and before each delete: an entry
// gone by then is kept as `changed`; any other failure (EACCES on another user's folder)
// keeps it as `unreadable`, with a diagnostic and the verdict uncertain. The other
// entries go on, and deletions already made are still reported.
//
// `--apply` deletes exactly what the dry run lists. Each item is checked again right
// before its delete: its place's guarded folders and the item itself must not be links
// (kept as `link`), and one whose age changed is kept with the reason `changed`.
// A run folder goes through git (cross-worktree.ts removeRuns: `git worktree remove`,
// `git worktree prune`, then the folder); anything else through rmSync, which never
// follows a link. A failed delete is a diagnostic, the item kept with the reason
// `delete-failed` and the verdict uncertain (exit 0), never dropped.
//
//   data.applied           false for a dry run, true for --apply
//   data.older_than_hours  the bar
//   data.items             `{ path, kind, age_hours, reason }` per orphaned entry: to
//                          delete (dry run) or deleted (--apply)
//   data.kept              `{ path, kind, reason }` per entry of a kind left alone:
//                          link, recent, running, changed, unreadable or
//                          delete-failed
//
// The temp root and the clock are injected (runClean), so a test never scans the real
// temporary folder.

import { lstatSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { linkProblem } from "../skills/_shared/link-check.mjs";
import { isOdinTempName } from "../skills/_shared/odin-temp.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { odinRoot, removeRuns, runIsLive } from "./cross-worktree.ts";
import { gitTop } from "./git.ts";

const USAGE = "odin clean [--apply] [--older-than <hours>]";
const KINDS = [
	"cross-run",
	"evidence-run",
	"seen-session",
	"patch",
	"temp",
] as const;
type Kind = (typeof KINDS)[number];
const KEPT_REASONS = [
	"link",
	"recent",
	"running",
	"changed",
	"unreadable",
	"delete-failed",
] as const;
type KeptReason = (typeof KEPT_REASONS)[number];

const HOUR_MS = 3_600_000;
const DEFAULT_HOURS = 24;
const SESSION_NAME = /^[0-9a-f]{32}$/;
const PATCH_NAME = /^[0-9a-f]{12}-[0-9a-f]{12}$/;
const WHOLE = /^\d+$/;

const DATA_SCHEMA = schema.object({
	applied: schema.boolean(),
	older_than_hours: schema.integer(),
	items: schema.array(
		schema.object({
			path: schema.string(),
			kind: schema.oneOfValues(KINDS),
			age_hours: schema.number(),
			reason: schema.string(),
		}),
	),
	kept: schema.array(
		schema.object({
			path: schema.string(),
			kind: schema.oneOfValues(KINDS),
			reason: schema.oneOfValues(KEPT_REASONS),
		}),
	),
});

/** Where `odin clean` runs: the folder it was called in, the temporary folder it
    sweeps, and the clock. */
export type CleanAt = {
	readonly cwd: string;
	readonly tempRoot: string;
	readonly now: () => number;
};

type Item = {
	readonly path: string;
	readonly kind: Kind;
	readonly age_hours: number;
	readonly reason: string;
};

type Kept = {
	readonly path: string;
	readonly kind: Kind;
	readonly reason: KeptReason;
};

/** An entry of a kind, not a link, to be aged. */
type Candidate = { readonly path: string; readonly kind: Kind };

/** One folder holding entries of one kind: which of its names are that kind, and the
    folders above them that must not be links. */
type Place = {
	readonly root: string;
	readonly kind: Kind;
	readonly named: (name: string) => boolean;
	readonly guarded: readonly string[];
};

const places = (odin: string, tempRoot: string): Place[] => [
	...(["cross", "evidence"] as const).map((area) => ({
		root: `${odin}/${area}`,
		kind: `${area}-run` as const,
		named: () => true,
		guarded: [odin, `${odin}/${area}`],
	})),
	{
		root: `${odin}/guidance-seen`,
		kind: "seen-session",
		named: (name) => SESSION_NAME.test(name),
		guarded: [odin, `${odin}/guidance-seen`],
	},
	{
		root: `${odin}/patches`,
		kind: "patch",
		named: (name) => PATCH_NAME.test(name),
		guarded: [odin, `${odin}/patches`],
	},
	{ root: tempRoot, kind: "temp", named: isOdinTempName, guarded: [] },
];

/** A kept entry, and why when it could not be read or deleted (a diagnostic). */
type Held = { readonly kept: Kept; readonly why?: string };

type Found = { readonly candidates: Candidate[]; readonly kept: Held[] };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const vanished = (error: unknown): boolean =>
	(error as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** The entry a read failed on: gone is changed, anything else is unreadable, with
    why. */
const failedRead = ({ path, kind }: Candidate, error: unknown): Held =>
	vanished(error)
		? { kept: { path, kind, reason: "changed" } }
		: { kept: { path, kind, reason: "unreadable" }, why: messageOf(error) };

/** The entry at `path` of `kind`: a candidate folder, a kept link, or nothing (gone,
    or a file). */
const entryAt = ({ path, kind }: Candidate): Found => {
	if (linkProblem(path) !== null)
		return { candidates: [], kept: [{ kept: { path, kind, reason: "link" } }] };
	const entry = lstatSync(path, { throwIfNoEntry: false });
	return {
		candidates: entry?.isDirectory() ? [{ path, kind }] : [],
		kept: [],
	};
};

/** `entryAt`, a read failure kept per entry. */
const entrySafely = (entry: Candidate): Found => {
	try {
		return entryAt(entry);
	} catch (error) {
		return { candidates: [], kept: [failedRead(entry, error)] };
	}
};

/** The names in `place`, or what keeps it from being read. */
const namesIn = ({ root, kind, guarded }: Place): string[] | Found => {
	try {
		const linked = guarded.find((path) => linkProblem(path) !== null);
		if (linked !== undefined)
			return {
				candidates: [],
				kept: [{ kept: { path: linked, kind, reason: "link" } }],
			};
		if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
		return readdirSync(root);
	} catch (error) {
		if (vanished(error)) return [];
		return { candidates: [], kept: [failedRead({ path: root, kind }, error)] };
	}
};

/** The entries of `place`, none followed; a guarded folder that is a link is kept and
    nothing under it is read. A read failure is kept per entry, the others go on. */
const scanPlace = (place: Place): Found => {
	const names = namesIn(place);
	if (!Array.isArray(names)) return names;
	const found = names
		.filter(place.named)
		.sort()
		.map((name) =>
			entrySafely({ path: `${place.root}/${name}`, kind: place.kind }),
		);
	return {
		candidates: found.flatMap((f) => f.candidates),
		kept: found.flatMap((f) => f.kept),
	};
};

/** The newest mtime of the folder `path` and its direct children, none followed. */
const newestMtime = (path: string): number =>
	readdirSync(path).reduce(
		(newest, name) =>
			Math.max(
				newest,
				lstatSync(`${path}/${name}`, { throwIfNoEntry: false })?.mtimeMs ?? 0,
			),
		lstatSync(path).mtimeMs,
	);

const isRun = (kind: Kind): boolean =>
	kind === "cross-run" || kind === "evidence-run";

/** `candidate` judged against the bar: an orphaned item, or kept as running (a run
    whose owner is live, cross-worktree.ts runIsLive) or recent. */
const judge = (
	candidate: Candidate,
	hours: number,
	now: number,
): Item | Kept => {
	if (isRun(candidate.kind) && runIsLive(candidate.path))
		return { ...candidate, reason: "running" };
	const ageMs = now - newestMtime(candidate.path);
	if (ageMs <= hours * HOUR_MS) return { ...candidate, reason: "recent" };
	return {
		...candidate,
		age_hours: Math.round((ageMs / HOUR_MS) * 10) / 10,
		reason: `older than ${hours}h`,
	};
};

const isItem = (entry: Item | Kept): entry is Item => "age_hours" in entry;

/** `candidate` judged, a read failure kept (failedRead) instead of thrown. */
const judgeSafely = (
	candidate: Candidate,
	hours: number,
	now: number,
): { readonly item: Item } | Held => {
	try {
		const entry = judge(candidate, hours, now);
		return isItem(entry) ? { item: entry } : { kept: entry };
	} catch (error) {
		return failedRead(candidate, error);
	}
};

/** Each kept entry once (a linked `odin` folder guards three places). */
const once = (held: readonly Held[]): Held[] =>
	held.filter(
		(entry, at) =>
			held.findIndex((h) => h.kept.path === entry.kept.path) === at,
	);

/** One diagnostic per kept entry that has a why. */
const diagnosticsOf = (held: readonly Held[]): string[] =>
	held.flatMap(({ kept, why }) =>
		why === undefined ? [] : [`clean: ${kept.path} kept: ${why}`],
	);

const hoursOf = (value: string | undefined): number => {
	if (value === undefined) return DEFAULT_HOURS;
	if (!WHOLE.test(value) || Number(value) < 1)
		throw new UsageError(
			`--older-than takes a whole number of hours, at least 1: ${value}`,
		);
	return Number(value);
};

/** What one call found: the repository, the bar, whether to delete, the orphaned items,
    the entries kept, why any could not be read, and each kind's guarded folders (checked
    again before each delete). */
export type Plan = {
	readonly top: string;
	readonly hours: number;
	readonly apply: boolean;
	readonly items: readonly Item[];
	readonly kept: readonly Kept[];
	readonly diagnostics: readonly string[];
	readonly guards: ReadonlyMap<Kind, readonly string[]>;
};

/** The dry run of `odin clean ...args` at `at`; throws (broken) on a bad call or
    outside a git repository. */
export const planClean = (args: readonly string[], at: CleanAt): Plan => {
	const { positionals, values } = parseCall(args, {
		apply: { type: "boolean" },
		"older-than": { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	const hours = hoursOf(values["older-than"]);
	const top = gitTop(at.cwd);
	const placed = places(odinRoot(top), realPosix(at.tempRoot));
	const found = placed.map(scanPlace);
	const now = at.now();
	const judged = found
		.flatMap((f) => f.candidates)
		.map((candidate) => judgeSafely(candidate, hours, now));
	const held = once([
		...found.flatMap((f) => f.kept),
		...judged.filter((entry): entry is Held => "kept" in entry),
	]);
	return {
		top,
		hours,
		apply: values.apply === true,
		items: judged.flatMap((entry) => ("item" in entry ? [entry.item] : [])),
		kept: held.map((entry) => entry.kept),
		diagnostics: diagnosticsOf(held),
		guards: new Map(placed.map((place) => [place.kind, place.guarded])),
	};
};

/** Null when `item` is still an orphaned folder of its kind, not a link; else why it
    is kept now: running (its owner came alive) or changed. */
const keptNow = (item: Item, hours: number, now: number): KeptReason | null => {
	const [again] = entryAt(item).candidates;
	if (again === undefined) return "changed";
	const entry = judge(again, hours, now);
	if (isItem(entry)) return null;
	return entry.reason === "running" ? "running" : "changed";
};

/** Why `item` must be kept right before its delete (a guarded folder or the item now
    a link, its owner live, its age changed, a read failure), or null to delete it. */
const recheck = (plan: Plan, item: Item, now: number): Held | null => {
	const { path, kind } = item;
	try {
		const guards = plan.guards.get(kind) ?? [];
		if (guards.some((guard) => linkProblem(guard) !== null))
			return { kept: { path, kind, reason: "link" } };
		const reason = keptNow(item, plan.hours, now);
		return reason === null ? null : { kept: { path, kind, reason } };
	} catch (error) {
		return failedRead(item, error);
	}
};

/** Deletes `item`: a run through git (cross-worktree.ts), else rmSync, which never
    follows a link. Why it could not, or null. */
const deleteItem = (top: string, item: Item): string | null => {
	if (isRun(item.kind)) return removeRuns(top, [item.path])[0] ?? null;
	try {
		rmSync(item.path, { recursive: true });
		return null;
	} catch (error) {
		return messageOf(error);
	}
};

/** What `--apply` did: the items deleted, those kept, and why each failed one failed. */
type Applied = {
	readonly items: readonly Item[];
	readonly kept: readonly Kept[];
	readonly diagnostics: readonly string[];
};

type Outcome = { readonly deleted: Item } | Held;

const outcomeOf = (plan: Plan, item: Item, now: number): Outcome => {
	const held = recheck(plan, item, now);
	if (held !== null) return held;
	const why = deleteItem(plan.top, item);
	const { path, kind } = item;
	return why === null
		? { deleted: item }
		: { kept: { path, kind, reason: "delete-failed" }, why };
};

/** Deletes each item of `plan`, each checked again (guarded folders, age and link)
    right before; a failure keeps that item and the others go on. */
export const applyPlan = (plan: Plan, at: CleanAt): Applied => {
	const outcomes = plan.items.map((item) => outcomeOf(plan, item, at.now()));
	const held = outcomes.filter((o): o is Held => "kept" in o);
	return {
		items: outcomes.flatMap((o) => ("deleted" in o ? [o.deleted] : [])),
		kept: held.map((o) => o.kept),
		diagnostics: diagnosticsOf(held),
	};
};

const dryResult = (plan: Plan): CommandResult => ({
	status: "ok",
	exitCode: 0,
	verdict: plan.diagnostics.length ? "uncertain" : "acceptable",
	summary: `clean (dry run): ${plan.items.length} orphaned items older than ${plan.hours}h, ${plan.kept.length} kept${plan.diagnostics.length ? `, ${plan.diagnostics.length} could not be read` : ""}; pass --apply to delete them.`,
	data: {
		applied: false,
		older_than_hours: plan.hours,
		items: plan.items,
		kept: plan.kept,
	},
	diagnostics: plan.diagnostics,
});

const appliedResult = (plan: Plan, done: Applied): CommandResult => {
	const kept = [...plan.kept, ...done.kept];
	const diagnostics = [...plan.diagnostics, ...done.diagnostics];
	const failed = diagnostics.length;
	return {
		status: "ok",
		exitCode: 0,
		verdict: failed ? "uncertain" : "acceptable",
		summary: `clean: ${done.items.length} orphaned items older than ${plan.hours}h deleted, ${kept.length} kept${failed ? `, ${failed} could not be read or deleted` : ""}.`,
		data: {
			applied: true,
			older_than_hours: plan.hours,
			items: done.items,
			kept,
		},
		diagnostics,
	};
};

/** `odin clean ...args` at `at`: the result, or a throw (broken). */
export const runClean = (
	args: readonly string[],
	at: CleanAt,
): CommandResult => {
	const plan = planClean(args, at);
	return plan.apply
		? appliedResult(plan, applyPlan(plan, at))
		: dryResult(plan);
};

export const cleanCommand: Command = {
	name: "clean",
	summary:
		"List orphaned Odin clutter (old cross and evidence run folders, seen-mark sessions, Odin temp folders) as a dry run, or --apply to delete it.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) =>
		runClean(args, { cwd, tempRoot: tmpdir(), now: Date.now }),
};
