// packet-rejected.ts — `odin packet` section 6's entries: the rejected items
// (packet-rejected-sources.ts) that cite a touched file, under its name now or an
// earlier one (`git log --follow` at the checked commit: the candidate in candidate
// mode, else the history revision). A store entry is `current` when its quoted lines
// still read, in order, within three lines of its cited range at the checked commit;
// anything else is `possibly stale (<why>)`, never hidden. A decision `odin decide`
// logged (packet-decisions.ts) gives one entry per rejected option: on its target when
// that is the slice file or intent.md (`current`, no line), else on a touched file it
// cites (no quote: possibly stale). One entry per source file and finding (option,
// rejected option of a decision). The slice's own mechanism options (in its evidence
// folder) count whatever file they name: a reviewer could re-raise them, and before the
// build the write-set may not hold that file yet; one that names no location shows on the
// slice file, with no line. Before the build a write-set's folder or glob reaches every
// path it allows, by its name as cited. What could not be read or matched is a gap, named
// in the section. The slice's own options come first, then exact path before an earlier
// name, current before stale, rejected before falsified before decision before option,
// newest source file first; at most MAX_ENTRIES.

import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import type { DecisionEntry } from "./decision-log.ts";
import { gitProblem, runGit } from "./git.ts";
import { type SliceDecisions, targetsSlice } from "./packet-decisions.ts";
import type { PacketModel } from "./packet-model.ts";
import {
	type Citation,
	KINDS,
	type RejectedKind,
	readSources,
	type SourceItem,
	type Undecided,
} from "./packet-rejected-sources.ts";
import type { AbsPath, Notes, RepoPath, Rev } from "./packet-types.ts";
import { allows, isConcrete } from "./packet-writeset.ts";

const MAX_ENTRIES = 5;
const MAX_FOLLOWED = 30;
const MAX_TEXT = 200;
const MAX_CLAIM = 120;
const WINDOW = 3;
const UNREADABLE = "possibly stale (file not readable at the checked commit)";

export type RejectedEntry = {
	readonly path: RepoPath;
	/** Null for a decision matched by its target and for an option that names no code
	    location: each names a file, not a line. */
	readonly line: number | null;
	readonly kind: RejectedKind;
	readonly claim: string;
	readonly reason: string;
	readonly source: string;
	readonly freshness: string;
};

export type Rejected = {
	readonly entries: readonly RejectedEntry[];
	readonly more: number;
	/** Why some rejections are not among the entries, one reason each. */
	readonly gaps: readonly string[];
};

/** How a cited path reaches a touched file. */
type Hit = { readonly touched: RepoPath; readonly exact: boolean };

/** Every earlier name of `path` at `rev`, or why git could not say. */
const earlierNames = (
	root: AbsPath,
	rev: Rev,
	path: RepoPath,
): string[] | string => {
	const run = runGit(root, [
		"log",
		"--follow",
		"--name-only",
		"--format=%H",
		rev,
		"--",
		path,
	]);
	if (!run.ok) return gitProblem(run);
	return [
		...new Set(
			run.stdout
				.split("\n")
				.filter((l) => l !== "" && l !== path && !/^[0-9a-f]{40,64}$/.test(l)),
		),
	];
};

const addHit = (lookup: Map<string, Hit[]>, cited: string, hit: Hit) =>
	lookup.set(cited, [...(lookup.get(cited) ?? []), hit]);

/** Each path a source may cite, mapped to the touched files it names. */
const lookupOf = (
	model: PacketModel,
	rev: Rev | null,
	notes: Notes,
): Map<string, Hit[]> => {
	const lookup = new Map<string, Hit[]>();
	for (const touched of model.touched)
		addHit(lookup, touched, { touched, exact: true });
	if (model.touched.length === 0) return lookup;
	if (rev === null) {
		notes.push(
			"already rejected: no commit to follow renames: exact paths only",
		);
		return lookup;
	}
	const followed = model.touched.slice(0, MAX_FOLLOWED);
	const rest = model.touched.length - followed.length;
	if (rest > 0)
		notes.push(
			`already rejected: renames followed for the first ${MAX_FOLLOWED} touched files only; ${rest} more matched by exact path`,
		);
	for (const touched of followed) {
		const names = earlierNames(model.located.root, rev, touched);
		if (typeof names === "string") {
			notes.push(
				`already rejected: git log --follow failed for ${touched}: ${names}; exact path only`,
			);
			continue;
		}
		for (const old of names) addHit(lookup, old, { touched, exact: false });
	}
	return lookup;
};

/** The file at `path` in `rev`, as LF lines, or null when git cannot show it. */
const fileLines = (
	root: AbsPath,
	rev: Rev,
	path: RepoPath,
): string[] | null => {
	const run = runGit(root, ["show", `${rev}:${path}`]);
	return run.ok ? run.stdout.replace(/\r\n/g, "\n").split("\n") : null;
};

/** True when the quoted lines (trimmed, blanks dropped) read in order within WINDOW
    lines of `c`'s range. */
const quoteHolds = (lines: readonly string[], c: Citation): boolean => {
	const from = Math.max(1, c.line - WINDOW);
	const to = Math.min(lines.length, c.endLine + WINDOW);
	const window = lines.slice(from - 1, to).map((l) => l.trim());
	let at = 0;
	for (const want of (c.quoted ?? []).map((q) => q.trim()).filter(Boolean)) {
		const found = window.indexOf(want, at);
		if (found === -1) return false;
		at = found + 1;
	}
	return true;
};

type Reader = (path: RepoPath) => string[] | null;

/** How fresh citation `c`, reaching `hit`, is at the checked commit. */
const freshnessOf = (
	c: Citation,
	hit: Hit,
	rev: Rev | null,
	read: Reader,
): string => {
	if (c.quoted === null) return "possibly stale (no quote to check)";
	if (rev === null) return "possibly stale (no commit to check quote)";
	const lines = read(hit.touched);
	if (lines === null) return UNREADABLE;
	if (quoteHolds(lines, c)) return "current";
	return hit.exact
		? "possibly stale (quote moved or changed)"
		: `possibly stale (renamed from ${c.path})`;
};

/** `text` on one line: line breaks and control characters out, spaces collapsed. */
const oneLine = (text: string): string =>
	text
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();

const cut = (text: string, max: number): string =>
	text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;

/** The claim and reason shown: one line each, redacted when a secret rule hits either,
    and together at most MAX_TEXT characters. */
const shownText = (item: SourceItem) => {
	const claim = oneLine(item.claim);
	const reason = oneLine(item.reason);
	const rule = [...lineRuleIds(claim), ...lineRuleIds(reason)][0];
	if (rule) return { claim: `[redacted: ${rule}]`, reason: "" };
	if (claim.length + reason.length <= MAX_TEXT) return { claim, reason };
	const kept = cut(claim, MAX_CLAIM);
	return { claim: kept, reason: cut(reason, MAX_TEXT - kept.length) };
};

type Ranked = RejectedEntry & {
	readonly id: string;
	readonly exact: boolean;
	readonly store: string;
	/** An option of the slice's own evidence: it leads, being the slice's latest. */
	readonly own: boolean;
};

const isCurrent = (e: Ranked) => e.freshness === "current";
const isReadable = (e: Ranked) => e.freshness !== UNREADABLE;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Better first: readable at the checked commit, exact, current. Readable leads so a
    file the slice renamed is shown on its live name, not the deleted one. */
const byPreference = (a: Ranked, b: Ranked) =>
	Number(isReadable(b)) - Number(isReadable(a)) ||
	Number(b.exact) - Number(a.exact) ||
	Number(isCurrent(b)) - Number(isCurrent(a));

const byPlace = (a: Ranked, b: Ranked) =>
	Number(a.line === null) - Number(b.line === null) ||
	baseName(b.source).localeCompare(baseName(a.source)) ||
	b.source.localeCompare(a.source) ||
	a.path.localeCompare(b.path) ||
	(a.line ?? 0) - (b.line ?? 0) ||
	a.id.localeCompare(b.id);

const byOrder = (a: Ranked, b: Ranked) =>
	Number(b.own) - Number(a.own) ||
	byPreference(a, b) ||
	KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
	byPlace(a, b);

/** The touched files a cited path of `source` reaches; a path the slice's own options
    name counts as it stands. */
type Reach = (path: RepoPath, source: string) => readonly Hit[];

/** True for a file of the slice's own evidence folder, as shown. */
const isOwn = (model: PacketModel, source: string): boolean => {
	const { feature, slice } = model.located;
	const folder = baseName(slice.abs).replace(/\.md$/, "");
	return source.startsWith(
		`.odin/evidence/features/${feature}/slices/${folder}/`,
	);
};

/** Before the build, a write-set's folder, glob or bare name reaches what it allows. */
const isPlanned = (model: PacketModel, path: RepoPath): boolean =>
	model.changed === null && model.writeSet.some((e) => allows(e, path));

const reachOf =
	(model: PacketModel, lookup: ReadonlyMap<string, readonly Hit[]>): Reach =>
	(path, source) =>
		lookup.get(path) ??
		(isOwn(model, source) || isPlanned(model, path)
			? [{ touched: path, exact: true }]
			: []);

type Matching = {
	readonly reach: Reach;
	readonly rev: Rev | null;
	readonly read: Reader;
	readonly isOwn: (source: string) => boolean;
};

/** Every match of `item`'s citations. */
const matchesOf = (
	item: SourceItem,
	{ reach, rev, read, isOwn: owns }: Matching,
): Ranked[] => {
	const text = shownText(item);
	const own = owns(item.source);
	return item.citations.flatMap((c) =>
		reach(c.path, item.source).map((hit) => ({
			path: hit.touched,
			line: c.line,
			kind: item.kind,
			...text,
			source: item.source,
			freshness: freshnessOf(c, hit, rev, read),
			id: item.id,
			exact: hit.exact,
			store: item.store,
			own,
		})),
	);
};

/** The slice's own options that name no code location, on the slice file. */
const unplacedOptions = (
	model: PacketModel,
	items: readonly SourceItem[],
): Ranked[] =>
	items
		.filter((i) => i.citations.length === 0 && isOwn(model, i.source))
		.map((item) => ({
			path: model.located.slice.rel,
			line: null,
			kind: item.kind,
			...shownText(item),
			source: item.source,
			freshness: "possibly stale (no code location)",
			id: item.id,
			exact: true,
			store: item.store,
			own: true,
		}));

const keyOf = (m: { readonly store: string; readonly id: string }): string =>
	`${m.store}\0${m.id}`;

/** One entry per (store, id): the preferred match. The store is the canonical file, not
    the shown `source`, so two stores shown alike (one in a linked worktree, one in the
    main checkout) stay apart. */
const bestPerItem = (matches: readonly Ranked[]): Ranked[] => {
	const best = new Map<string, Ranked>();
	for (const m of matches) {
		const key = keyOf(m);
		const kept = best.get(key);
		if (!kept || byPreference(m, kept) < 0) best.set(key, m);
	}
	return [...best.values()];
};

const plain = ({
	id: _id,
	exact: _exact,
	store: _store,
	own: _own,
	...entry
}: Ranked): RejectedEntry => entry;

/** Each rejected option of the logged decision `e` as a source item, with a unique id
    (`<file>#<i>`) and the decision's cites, unquoted. */
const itemsOf = (e: DecisionEntry): SourceItem[] =>
	e.rejected.map((reason, i) => ({
		kind: "decision",
		id: `${e.file}#${i}`,
		source: e.file,
		store: e.abs,
		claim: e.choice,
		reason,
		citations: e.cites.map((c) => ({
			path: c.path,
			line: c.line,
			endLine: c.line,
			quoted: null,
		})),
	}));

/** The entries of the rejected options of the decisions that target the slice file or
    intent.md: on that file, with no line, and current (the target is the slice itself). */
const targetMatches = (decisions: SliceDecisions): Ranked[] =>
	decisions.entries
		.filter((e) => targetsSlice(decisions, e))
		.flatMap((e) =>
			itemsOf(e).map((item) => ({
				path: e.target,
				line: null,
				kind: item.kind,
				...shownText(item),
				source: item.source,
				freshness: "current",
				id: item.id,
				exact: true,
				store: item.store,
				own: false,
			})),
		);

/** Why some rejections are missing from the entries: source files that could not be
    read, options nobody chose between yet that this slice's files or folder hold, and
    rejections a write-set that names no file leaves unmatched. */
const gapsOf = (
	model: PacketModel,
	reach: Reach,
	sources: {
		readonly corrupt: readonly string[];
		readonly undecided: readonly Undecided[];
		readonly unread: readonly string[];
		readonly unmatched: number;
	},
): string[] => {
	const undecided = sources.undecided
		.filter(
			(u) =>
				isOwn(model, u.source) ||
				u.citations.some((c) => reach(c.path, u.source).length > 0),
		)
		.map((u) => u.source);
	const unplanned = model.changed === null && model.writeSet.length === 0;
	return [
		...(sources.corrupt.length
			? [
					`unreadable or malformed source file(s): ${sources.corrupt.join(", ")}`,
				]
			: []),
		...(undecided.length
			? [`no \`chosen:\` line yet in ${undecided.join(", ")}`]
			: []),
		...(sources.unread.length
			? [`unread option row(s) in ${sources.unread.join(", ")}`]
			: []),
		...(unplanned && sources.unmatched > 0
			? [
					`no touched files (the slice names no file), so ${sources.unmatched} earlier rejection(s) could not be matched`,
				]
			: []),
	];
};

/** The diagnostic for a planned folder or glob, whose files' earlier names git is not
    asked for, when some rejection matched nothing. */
const unfollowedNote = (model: PacketModel, unmatched: number): string[] => {
	const planned = model.changed === null ? model.writeSet : [];
	const wide = planned.filter((e) => !isConcrete(e));
	if (wide.length === 0 || unmatched === 0) return [];
	return [
		`already rejected: renames are not followed under ${wide.map((e) => `\`${e}\``).join(", ")}: ${unmatched} earlier rejection(s) on other paths not shown`,
	];
};

/** The Already rejected entries of the model's touched files and of the decisions on
    the slice. */
export const alreadyRejected = (model: PacketModel, notes: Notes): Rejected => {
	const { root, home } = model.located;
	const found = readSources([...new Set([home, root])], notes);
	const items = [...found.items, ...model.decisions.entries.flatMap(itemsOf)];
	const rev = model.revisions?.candidate ?? model.historyRev;
	const reach = reachOf(model, lookupOf(model, rev, notes));
	const cache = new Map<RepoPath, string[] | null>();
	const readAt: Reader = (path) => {
		if (!cache.has(path) && rev !== null)
			cache.set(path, fileLines(root, rev, path));
		return cache.get(path) ?? null;
	};
	const matching = {
		reach,
		rev,
		read: readAt,
		isOwn: (source: string) => isOwn(model, source),
	};
	const matches = [
		...targetMatches(model.decisions),
		...unplacedOptions(model, items),
		...items.flatMap((item) => matchesOf(item, matching)),
	];
	const shown = new Set(matches.map(keyOf));
	const ranked = bestPerItem(matches).sort(byOrder);
	const unmatched = items.filter(
		(i) => i.citations.length > 0 && !shown.has(keyOf(i)),
	).length;
	notes.push(...unfollowedNote(model, unmatched));
	return {
		entries: ranked.slice(0, MAX_ENTRIES).map(plain),
		more: Math.max(0, ranked.length - MAX_ENTRIES),
		gaps: gapsOf(model, reach, {
			corrupt: [...found.corrupt, ...model.decisions.corrupt],
			undecided: found.undecided,
			unread: found.unread,
			unmatched,
		}),
	};
};

const LABELS: Record<RejectedKind, string> = {
	rejected: "rejected",
	falsified: "falsified",
	decision: "rejected in decision",
	option: "option not chosen",
};

/** One entry as its packet line; an entry with no line names its file only. */
export const entryLine = (e: RejectedEntry): string => {
	const label = LABELS[e.kind];
	const text = e.reason
		? `${label} (${e.claim}): ${e.reason}`
		: `${label}: ${e.claim}`;
	const at = e.line === null ? e.path : `${e.path}:${e.line}`;
	return `${at} — ${text} (${e.source}) [${e.freshness}]`;
};
