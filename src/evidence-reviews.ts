// evidence-reviews.ts — the reviews gate of the Evidence Card. With explicit `--review`
// paths, exactly those stores are read (a `.md` review reads its same-stem `.json`
// store); a missing or corrupt one is broken. Otherwise only the stores of this branch
// or range count:
//   deep-review stores (`.odin/artifacts/reviews/*.json` with a `review` block) whose
//     branch is this branch or whose commit is in mergeBase..head;
//   cross-review files there or in any `reviews` folder under
//     `.odin/artifacts/features/` or `.odin/evidence/` (a slice's
//     `cross-review-<round>.json`, an `odin cross` review result) whose `rev` is in
//     range;
//   arch-review stores (`.odin/artifacts/architecture-reviews/*.json`) matching the
//     branch or a commit in range AND whose target overlaps a changed path (the commit
//     and branch read from the sibling `.md` frontmatter when the JSON lacks them).
// A store reviewed at another commit than head is `stale (<sha>)`; none is `not run
// (no review store for this branch/range)`. A deep-review store's open blockers (a
// critical or important `dr` finding still `open`, or `merge_status: blocked` in its
// review block or `.md` frontmatter) fail it: `failed (<n> open review blocker(s))`.
// That <n> is the raw count of open critical and important findings, `[subsumed-by
// <ID>]` ones included, so it can be higher than the review's `blockers_count`, which
// counts unique blockers only (W4-T1 B). An
// arch-review finding with `crossVerify: "disputed"` that is still `open` or has no
// `statusNote` is an open dispute: failed. Broken beats failed beats stale.
// Only a `--role review` cross record counts: a scout, verify or sweep record is no
// review store (a discovered one is noted under its role). The outer `odin cross`
// envelope is honoured: `status: "broken"` is broken, `verdict: "uncertain"` uncertain,
// `verdict: "changes-required"` failed, however its findings parsed. A discovered
// envelope with no rev to place it in the range is noted, never counted.
// An explicit path may be absolute; a broken one is named from the repository on, or only
// by its name when it lies outside. A review folder that is there but cannot be listed
// (a file, a dangling link, no permission) is broken, never a throw or not run; a
// linked folder under the feature or evidence tree is not followed.
// Per-source counts are review-yield.mjs's (so a `cross:` source shows).

import {
	type Dirent,
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { shownPath } from "../skills/_shared/real-path.mjs";
import {
	type BucketCounts,
	countBySource,
	type ReviewFinding,
	storeFindings,
} from "../skills/_shared/review-yield.mjs";
import { inRange, type Range, shaOf } from "./evidence-range.ts";
import {
	type Gate,
	labelOf,
	messageOf,
	type Outcome,
	outcome,
	PASSED,
	worstOf,
} from "./evidence-types.ts";

const REVIEWS = ".odin/artifacts/reviews";
const ARCH_REVIEWS = ".odin/artifacts/architecture-reviews";
// The trees whose `reviews` folders (any depth) hold cross-review files.
const REVIEW_TREES = [".odin/artifacts/features", ".odin/evidence"] as const;
const NONE = "no review store for this branch/range";

type Kind = "deep-review" | "cross" | "arch-review";

type Store = {
	readonly path: string;
	readonly kind: Kind;
	readonly sha: string | null;
	readonly branch: string | null;
	readonly target: string | null;
	readonly findings: readonly ReviewFinding[];
	readonly disputes: number;
	/** Open deep-review blockers: critical or important `dr` findings still open, or 1
	    for a store whose merge_status is blocked without one. */
	readonly blockers: number;
	/** What an `odin cross` envelope said of the record (passed for any other store). */
	readonly said: Outcome;
};

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const findingsOf = (json: Json): Json[] =>
	Array.isArray(json.findings) ? json.findings.filter(isObject) : [];

/** A JSON file that is no review store; `reason` says why (a discovered one is noted). */
class NotAStore extends Error {
	override name = "NotAStore";
}

/** A cross record: its data (null when a broken envelope holds none) and what the
    outer `odin cross` envelope said of it (passed for bare data). */
type Cross = { readonly data: Json | null; readonly said: Outcome };

/** What an `odin cross` envelope says: broken, an uncertain or changes-required
    verdict, else passed. */
const envelopeSays = (json: Json): Outcome => {
	if (json.status === "broken")
		return outcome("broken", `odin cross broken: ${text(json.summary) ?? "?"}`);
	if (json.verdict === "uncertain")
		return outcome("uncertain", "cross verdict uncertain");
	if (json.verdict === "changes-required")
		return outcome("failed", "cross verdict changes-required");
	return PASSED;
};

const isCrossData = (data: unknown): data is Json =>
	isObject(data) && data.schema_version === 1 && typeof data.role === "string";

/** The cross record a file holds (its data, or a whole `odin cross` envelope). */
const crossOf = (json: Json): Cross | null => {
	if (json.command !== "cross")
		return isCrossData(json) ? { data: json, said: PASSED } : null;
	const said = envelopeSays(json);
	const data = isCrossData(json.data) ? json.data : null;
	return data === null && said === PASSED ? null : { data, said };
};

/** The store of a cross record; only a `--role review` record is one. */
const crossStore = (path: string, raw: string, cross: Cross): Store => {
	const role = cross.data?.role ?? "review";
	if (role !== "review")
		throw new NotAStore(
			`a cross ${String(role)} record is not a review (only --role review counts)`,
		);
	return {
		path,
		kind: "cross",
		sha: text(cross.data?.rev),
		branch: null,
		target: null,
		findings: cross.data === null ? [] : storeFindings(raw),
		disputes: 0,
		blockers: 0,
		said: cross.said,
	};
};

const isOpenDispute = (f: Json): boolean =>
	f.crossVerify === "disputed" &&
	(f.status === "open" || text(f.statusNote) === null);

/** An arch-review store's commit and branch: the JSON's, else its `.md` sibling's. */
const archMeta = (path: string, json: Json) => {
	const md = path.replace(/\.json$/, ".md");
	const fm = existsSync(md) ? parseFrontmatter(readFileSync(md, "utf-8")) : {};
	return {
		sha: text(json.commit) ?? text(fm.commit),
		branch: text(json.branch) ?? text(fm.branch),
	};
};

const BLOCKING = new Set(["critical", "important"]);

const isOpenBlocker = (f: Json): boolean =>
	f.kind === "dr" &&
	f.status === "open" &&
	typeof f.severity === "string" &&
	BLOCKING.has(f.severity);

/** A deep-review store's merge_status: the review block's, else its `.md` sibling's. */
const mergeStatus = (path: string, review: Json): string | null => {
	const md = path.replace(/\.json$/, ".md");
	const fm = existsSync(md) ? parseFrontmatter(readFileSync(md, "utf-8")) : {};
	return text(review.merge_status) ?? text(fm.merge_status);
};

const blockersOf = (path: string, json: Json, review: Json): number => {
	const open = findingsOf(json).filter(isOpenBlocker).length;
	if (open > 0) return open;
	return mergeStatus(path, review) === "blocked" ? 1 : 0;
};

const archFindings = (json: Json): ReviewFinding[] =>
	findingsOf(json)
		.filter((f) => (f.kind ?? "ar") === "ar" && f.status !== "withdrawn")
		.map(() => ({ sources: ["arch-review"], bucket: "pending", triage: null }));

/** The store at `path` (repository-relative, or absolute as given); throws when it is
    missing or not JSON, and a NotAStore when it is no review store. */
const readStore = (root: string, path: string): Store => {
	const abs = resolve(root, path);
	const raw = readFileSync(abs, "utf-8");
	const json: unknown = JSON.parse(raw);
	if (!isObject(json)) throw new NotAStore("not a review store");
	const cross = crossOf(json);
	if (cross !== null) return crossStore(path, raw, cross);
	const base = { path, target: null, disputes: 0, blockers: 0, said: PASSED };
	if (isObject(json.review))
		return {
			...base,
			kind: "deep-review",
			sha: text(json.review.commit),
			branch: text(json.review.branch),
			findings: storeFindings(raw),
			blockers: blockersOf(abs, json, json.review),
		};
	if (Array.isArray(json.findings) && text(json.target) !== null)
		return {
			...base,
			kind: "arch-review",
			...archMeta(abs, json),
			target: text(json.target),
			findings: archFindings(json),
			disputes: findingsOf(json).filter(isOpenDispute).length,
		};
	throw new NotAStore("not a review store");
};

const codeOf = (error: unknown): string =>
	(error as { code?: string }).code ?? messageOf(error);

/** Why a store is broken, for a card that others read: never the system's own text,
    which holds the full path, nor the parser's, which quotes the file. */
const whyBroken = (error: unknown): string => {
	if (error instanceof SyntaxError) return "not JSON";
	const { code } = error as { code?: string };
	return code === undefined ? messageOf(error) : `cannot be read (${code})`;
};

/** What discovery lists under `root`: store paths, and a broken outcome per folder it
    could not list. */
type Listing = {
	readonly root: string;
	readonly paths: string[];
	readonly broken: Outcome[];
};

/** The lstat of the absolute `abs`, or undefined when it is absent (also under a file:
    POSIX says ENOTDIR where Windows says no entry); throws naming `dir` only. */
const linkAt = (abs: string, dir: string) => {
	try {
		return lstatSync(abs, { throwIfNoEntry: false });
	} catch (error) {
		if (codeOf(error) === "ENOTDIR") return undefined;
		throw new Error(`${dir} cannot be read (${codeOf(error)})`);
	}
};

/** The entries of the repository folder `dir`; none when it is absent. Throws, naming
    `dir` only, when it is there but cannot be listed: a dangling link, a file, no
    permission. */
const entriesOf = ({ root }: Listing, dir: string): Dirent[] => {
	const abs = join(root, ...dir.split("/"));
	const link = linkAt(abs, dir);
	if (link === undefined) return [];
	if (link.isSymbolicLink() && !existsSync(abs))
		throw new Error(`${dir} is a dangling link`);
	try {
		return readdirSync(abs, { withFileTypes: true });
	} catch (error) {
		throw new Error(`${dir} cannot be listed (${codeOf(error)})`);
	}
};

/** The entries of `dir`, or none with a broken outcome in `into` when it cannot be
    listed. */
const listed = (into: Listing, dir: string): Dirent[] => {
	try {
		return entriesOf(into, dir);
	} catch (error) {
		into.broken.push(outcome("broken", messageOf(error)));
		return [];
	}
};

/** Adds the `*.json` files of `dir`, sorted, to `into`. */
const addJsonFiles = (into: Listing, dir: string): void => {
	const names = listed(into, dir)
		.map((entry) => entry.name)
		.filter((name) => name.endsWith(".json"))
		.sort();
	into.paths.push(...names.map((name) => `${dir}/${name}`));
};

/** Every `reviews` folder under `top` (any depth), sorted, as repository-relative
    paths. A linked folder is not followed; a dangling one is broken in `into`. */
const reviewDirsUnder = (into: Listing, top: string): string[] => {
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const entry of listed(into, dir)) {
			const sub = `${dir}/${entry.name}`;
			if (entry.isSymbolicLink() && !existsSync(join(into.root, sub)))
				into.broken.push(outcome("broken", `${sub} is a dangling link`));
			if (!entry.isDirectory()) continue;
			if (entry.name === "reviews") found.push(sub);
			walk(sub);
		}
	};
	walk(top);
	return found.sort();
};

/** Every store path discovery reads, and the folders it could not list. */
const discoverable = (root: string): Listing => {
	const into: Listing = { root, paths: [], broken: [] };
	addJsonFiles(into, REVIEWS);
	addJsonFiles(into, ARCH_REVIEWS);
	for (const top of REVIEW_TREES)
		for (const dir of reviewDirsUnder(into, top)) addJsonFiles(into, dir);
	return into;
};

const overlaps = (target: string | null, range: Range): boolean => {
	const t = (target ?? "").replace(/^\.\//, "").replace(/\/$/, "");
	if (t === "" || t === ".") return range.files.length > 0;
	return range.files.some((f) => f.path === t || f.path.startsWith(`${t}/`));
};

/** True when a discovered store belongs to this branch or range. */
const belongs = (store: Store, range: Range): boolean => {
	const reviewedInRange = commitInRange(store, range);
	if (store.kind === "cross") return reviewedInRange;
	const own = sameBranch(store, range) || reviewedInRange;
	if (store.kind === "arch-review") return own && overlaps(store.target, range);
	return own;
};

/** True when the store's commit is one of mergeBase..head. */
const commitInRange = (store: Store, range: Range): boolean => {
	const sha = store.sha === null ? null : shaOf(range, store.sha);
	return sha !== null && inRange(range, sha);
};

const sameBranch = (store: Store, range: Range): boolean =>
	store.branch !== null && store.branch === range.branch;

type Read = {
	readonly stores: Store[];
	readonly broken: Outcome[];
	readonly notes: string[];
};

/** The discovered stores of this branch/range; a corrupt one is broken, a JSON that is
    no review store a diagnostic. */
const discover = (range: Range): Read => {
	const { paths, broken } = discoverable(range.root);
	const read: Read = { stores: [], broken, notes: [] };
	for (const path of paths) {
		try {
			const store = readStore(range.root, path);
			if (belongs(store, range)) read.stores.push(store);
			else if (store.sha === null && store.said !== PASSED)
				read.notes.push(
					`reviews: skipped ${path}: ${labelOf(store.said)}, with no rev to place it in this range`,
				);
		} catch (error) {
			if (error instanceof NotAStore)
				read.notes.push(`reviews: skipped ${path}: ${error.message}`);
			else read.broken.push(outcome("broken", `${path}: ${whyBroken(error)}`));
		}
	}
	return read;
};

const storePath = (given: string): string =>
	given.endsWith(".md") ? given.replace(/\.md$/, ".json") : given;

/** Exactly the given stores; any that cannot be read is broken. */
const explicit = (range: Range, paths: readonly string[]): Read => {
	const read: Read = { stores: [], broken: [], notes: [] };
	for (const given of paths) {
		const path = storePath(given).replaceAll("\\", "/");
		try {
			read.stores.push(readStore(range.root, path));
		} catch (error) {
			const shown = shownPath(resolve(range.root, path), range.root);
			read.broken.push(outcome("broken", `${shown}: ${whyBroken(error)}`));
		}
	}
	return read;
};

const staleness = (store: Store, range: Range): Outcome => {
	const sha = store.sha === null ? null : shaOf(range, store.sha);
	if (sha === range.head) return PASSED;
	return outcome("stale", (sha ?? store.sha ?? "unknown").slice(0, 12));
};

const sourcesDetail = (stores: readonly Store[]): string => {
	const counts = countBySource(stores.flatMap((s) => [...s.findings]));
	const total = (c: BucketCounts) =>
		c.acted + c["not-acted"] + c.deferred + c.pending + c.unknown;
	const parts = counts.map(([source, c]) => `${source} ${total(c)}`);
	return [`${stores.length} store(s)`, ...parts].join(", ");
};

/** The reviews gate and its diagnostics. */
export const reviewsGate = (
	range: Range,
	paths: readonly string[],
): { gate: Gate; notes: string[] } => {
	const read = paths.length > 0 ? explicit(range, paths) : discover(range);
	const sum = (key: "disputes" | "blockers") =>
		read.stores.reduce((n, s) => n + s[key], 0);
	const failing = (n: number, what: string): Outcome[] =>
		n > 0 ? [outcome("failed", `${n} ${what}`)] : [];
	const folded = worstOf(
		[
			...read.broken,
			...failing(sum("blockers"), "open review blocker(s)"),
			...failing(sum("disputes"), "open disputed cross-verify"),
			...read.stores.map((s) => s.said),
			...read.stores.map((s) => staleness(s, range)),
		],
		read.stores.length > 0 ? PASSED : outcome("not run", NONE),
	);
	const empty = read.stores.length === 0 && read.broken.length === 0;
	return {
		gate: {
			name: "reviews",
			...(empty ? outcome("not run", NONE) : folded),
			detail: read.stores.length > 0 ? sourcesDetail(read.stores) : null,
		},
		notes: read.notes,
	};
};
