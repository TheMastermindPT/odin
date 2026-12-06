// ratchet-rules.ts: what `odin ratchet` and the Evidence Card's ratchets gate count for
// a rule entry `{ id, rule, paths }` (Graduate-to-Rule S1), from git only:
//   - the rule file is read from git at its policy revision (R1): HEAD for `odin
//     ratchet`, the merge-base or the head in the Evidence Card. One not committed
//     there, a link, or a file rule-file.ts rejects throws (broken);
//   - the blobs committed at `rev` that a rule's language and paths match are exported
//     into a temp folder (TEMP_PREFIX.rules), every `ast-grep-ignore` turned into the
//     same-length inert `odin-no-ignore!`, so lines and columns stay put (R2). A link,
//     a binary blob, one over MAX_BLOB_BYTES, one git cannot read, one the file system
//     cannot write, and two paths that differ only in case where the file system cannot
//     tell them apart are named in `unsure`, never counted clean;
//   - every runnable rule runs in ONE `ast-grep scan -c <tmp>/sgconfig.yml
//     --json=compact .` (ast-grep-run.ts), each rule's copy scoped to an exact list of
//     its exported files, its `metadata.odin.allow` paths compiled into `ignores`. Only
//     hits on those files, not allowed, are counted, read by Odin's own globs. The
//     folder is removed in `finally`;
//   - a rule in a language Odin cannot run, and every rule when ast-grep is missing, is
//     `uncounted` (uncertain), never 0 hits; a failed run or output Odin cannot read
//     throws (broken);
//   - a run over 5 s adds a `slow` note naming the ms and the rule count (D4).
// countAllRatchets counts pattern and rule entries together, in config order.
//
// Importable: countRuleRatchets, countAllRatchets, and the RuleRun, RuleDeps and Counted
// types.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { looksBinary } from "../skills/_shared/lane.mjs";
import {
	matchesGlob,
	type RatchetEntry,
	type RuleRatchetEntry,
} from "../skills/_shared/odin-config.mjs";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { firstLine, runAstGrep } from "./ast-grep-run.ts";
import { fileAt } from "./git-rev.ts";
import { countRatchets, type RatchetCount } from "./ratchet-count.ts";
import {
	compiledRule,
	parseRuleFile,
	type RuleFile,
	UNSUPPORTED_NOTE,
} from "./rule-file.ts";
import {
	blobSizes,
	type GitRepo,
	MAX_BLOB_BYTES,
	readBlobs,
	type Target,
	treeTargets,
} from "./scan-git.ts";

/** One rule entry and the revision its rule file is read at (null: none). */
type RuleJob = {
	readonly entry: RuleRatchetEntry;
	readonly ruleRev: string | null;
};

/** The rule entries to count in the blobs committed at `rev` (null: no files). */
export type RuleRun = {
	readonly repo: GitRepo;
	readonly rev: string | null;
	readonly jobs: readonly RuleJob[];
};

export type RuleDeps = { readonly now: () => number };

export type Counted = {
	readonly counts: RatchetCount[];
	readonly notes: string[];
};

const MAX_PLACES = 10;
const SLOW_MS = 5000;
const UNAVAILABLE = "unavailable: ast-grep";
const IGNORE_TOKEN = Buffer.from("ast-grep-ignore");
const INERT_TOKEN = Buffer.from("odin-no-ignore!");
const NO_IGNORE = [
	"hidden",
	"dot",
	"exclude",
	"global",
	"parent",
	"vcs",
].flatMap((kind) => ["--no-ignore", kind]);
const FOLDS_CASE =
	process.platform === "win32" || process.platform === "darwin";

/** One rule file read for its entry. */
type Loaded = { readonly entry: RuleRatchetEntry; readonly file: RuleFile };

/** A loaded rule whose language Odin runs, with the files it scans. */
type Scoped = Loaded & {
	readonly files: ReadonlySet<string>;
	readonly ignores: ReadonlySet<string>;
	readonly unsure: readonly string[];
};

const loadRule = (repo: GitRepo, { entry, ruleRev }: RuleJob): Loaded => {
	if (ruleRev === null)
		throw new Error(`${entry.rule} is not committed: HEAD names no commit`);
	const text = fileAt({ root: repo.top, rev: ruleRev, path: entry.rule });
	if (text === undefined)
		throw new Error(`${entry.rule} is not committed at ${ruleRev}`);
	return {
		entry,
		file: parseRuleFile(text, { id: entry.id, path: entry.rule }),
	};
};

/** True when the loaded rule reads the root-relative `path`. */
const wants = ({ entry, file }: Loaded, path: string): boolean => {
	const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
	return (
		path.includes(".") &&
		(file.language?.exts.includes(ext) ?? false) &&
		entry.paths.some((glob) => matchesGlob(glob, path))
	);
};

// ---- the export ---------------------------------------------------------------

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

/** What the export wrote, and what it could not. */
type Exported = {
	readonly written: ReadonlySet<string>;
	readonly unsure: ReadonlySet<string>;
};

/** The bytes of each target that can be read whole, by path; a link has none. */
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
		t.link ? null : (bytes.get(t.oid) ?? null);
};

/** The paths of `targets` another one clashes with when case does not count. */
const caseClashes = (targets: readonly Target[]): Set<string> => {
	if (!FOLDS_CASE) return new Set();
	const seen = new Map<string, string[]>();
	for (const { path } of targets) {
		const key = path.toLowerCase();
		seen.set(key, [...(seen.get(key) ?? []), path]);
	}
	return new Set([...seen.values()].filter((p) => p.length > 1).flat());
};

/** Writes `bytes` at the root-relative `path` under `tree`; false when it cannot. */
const writeTo = (tree: string, path: string, bytes: Buffer): boolean => {
	try {
		const file = join(tree, ...path.split("/"));
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, neutralized(bytes));
		return true;
	} catch {
		return false;
	}
};

const exportTargets = (
	repo: GitRepo,
	targets: readonly Target[],
	tree: string,
): Exported => {
	const bytesOf = readTargets(repo, targets);
	const clashes = caseClashes(targets);
	const written = new Set<string>();
	const unsure = new Set<string>();
	for (const target of targets) {
		const bytes = clashes.has(target.path) ? null : bytesOf(target);
		const ok =
			bytes !== null &&
			!looksBinary(bytes) &&
			writeTo(tree, target.path, bytes);
		(ok ? written : unsure).add(target.path);
	}
	return { written, unsure };
};

// ---- the run ------------------------------------------------------------------

const scopeOf = (
	rule: Loaded,
	paths: readonly string[],
	exported: Exported,
): Scoped => {
	const mine = paths.filter((path) => wants(rule, path));
	const files = mine.filter((path) => exported.written.has(path));
	const allowed = (path: string) =>
		rule.file.allow.some(({ path: glob }) => matchesGlob(glob, path));
	return {
		...rule,
		files: new Set(files),
		ignores: new Set(files.filter(allowed)),
		unsure: mine.filter((path) => exported.unsure.has(path)),
	};
};

/** Writes the sgconfig and each rule's scoped copy; returns the sgconfig's path. */
const writeConfig = (dir: string, rules: readonly Scoped[]): string => {
	mkdirSync(join(dir, "rules"), { recursive: true });
	for (const rule of rules)
		writeFileSync(
			join(dir, "rules", `${rule.entry.id}.yml`),
			compiledRule(rule.file, {
				files: [...rule.files],
				ignores: [...rule.ignores],
			}),
		);
	const config = join(dir, "sgconfig.yml");
	writeFileSync(config, "ruleDirs:\n  - rules\n");
	return config;
};

/** One hit: the rule, the root-relative file, and its 0-based line. */
type Hit = {
	readonly ruleId: string;
	readonly file: string;
	readonly line: number;
};

const UNREADABLE = "ast-grep printed output Odin cannot read";

/** One ast-grep match as `--json=compact` prints it, before it is checked. */
type RawHit = {
	readonly ruleId?: unknown;
	readonly file?: unknown;
	readonly range?: { readonly start?: { readonly line?: unknown } };
} | null;

/** The 0-based line `raw` starts at, or null when it names none. */
const lineOf = (raw: RawHit): number | null => {
	const line = raw?.range?.start?.line;
	return typeof line === "number" && Number.isInteger(line) ? line : null;
};

/** The hit `raw` names, or null when it lacks a rule id, a file or a line. */
const readHit = (raw: RawHit): Hit | null => {
	const line = lineOf(raw);
	if (line === null || raw === null) return null;
	const { ruleId, file } = raw;
	if (typeof ruleId !== "string" || typeof file !== "string") return null;
	return {
		ruleId,
		file: file.replaceAll("\\", "/").replace(/^\.\//, ""),
		line,
	};
};

const hitOf = (value: unknown): Hit => {
	const hit = readHit(value as RawHit);
	if (hit === null) throw new Error(UNREADABLE);
	return hit;
};

const hitsOf = (stdout: string): Hit[] => {
	let value: unknown;
	try {
		value = JSON.parse(stdout);
	} catch {
		throw new Error(UNREADABLE);
	}
	if (!Array.isArray(value)) throw new Error(UNREADABLE);
	return value.map(hitOf);
};

const byPlace = (a: Hit, b: Hit): number =>
	a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line;

const countOf = (rule: Scoped, hits: readonly Hit[]): RatchetCount => {
	const mine = hits
		.filter((hit) => hit.ruleId === rule.entry.id)
		.filter((hit) => rule.files.has(hit.file) && !rule.ignores.has(hit.file))
		.sort(byPlace);
	return {
		id: rule.entry.id,
		count: mine.length,
		where: mine
			.slice(0, MAX_PLACES)
			.map((hit) => `${hit.file}:${hit.line + 1}`),
		unsure: rule.unsure,
		uncounted: null,
	};
};

const uncounted = (
	id: string,
	why: string,
	unsure: readonly string[] = [],
) => ({
	id,
	count: 0,
	where: [],
	unsure,
	uncounted: why,
});

/** The scan's hits, or null when ast-grep is missing; a failed run throws. */
const scan = (dir: string, config: string): Hit[] | null => {
	const run = runAstGrep(
		["scan", "-c", config, "--json=compact", ...NO_IGNORE, "."],
		join(dir, "tree"),
	);
	if (run.kind === "missing") return null;
	if (run.status !== 0 && run.status !== 1)
		throw new Error(
			`ast-grep scan failed: exit ${run.status}: ${firstLine(run.stderr) || "(no stderr)"}`,
		);
	return hitsOf(run.stdout);
};

/** Each runnable rule counted in one scan, with the run's notes. */
const runRules = (
	run: RuleRun,
	rules: readonly Loaded[],
	deps: RuleDeps,
): Counted => {
	const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX.rules));
	try {
		const tree = join(dir, "tree");
		mkdirSync(tree);
		const targets = (
			run.rev === null ? [] : treeTargets(run.repo, run.rev)
		).filter((t) => rules.some((rule) => wants(rule, t.path)));
		const exported = exportTargets(run.repo, targets, tree);
		const paths = targets.map((t) => t.path);
		const scoped = rules.map((rule) => scopeOf(rule, paths, exported));
		const config = writeConfig(join(dir, "odin"), scoped);
		const start = deps.now();
		const hits = scan(dir, config);
		const ms = Math.round(deps.now() - start);
		if (hits === null)
			return {
				counts: scoped.map((rule) =>
					uncounted(rule.entry.id, UNAVAILABLE, rule.unsure),
				),
				notes: [],
			};
		const notes =
			ms > SLOW_MS
				? [`slow: ast-grep took ${ms} ms for ${rules.length} rule(s)`]
				: [];
		return { counts: scoped.map((rule) => countOf(rule, hits)), notes };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

const DEFAULT_DEPS: RuleDeps = { now: () => performance.now() };

/** Each rule entry of `run` counted, in order, with the run's notes. Throws when a rule
    file cannot be used, or ast-grep fails or prints what Odin cannot read. */
export const countRuleRatchets = (
	run: RuleRun,
	deps: RuleDeps = DEFAULT_DEPS,
): Counted => {
	const loaded = run.jobs.map((job) => loadRule(run.repo, job));
	const runnable = loaded.filter((rule) => rule.file.language !== null);
	const ran =
		runnable.length > 0
			? runRules(run, runnable, deps)
			: { counts: [], notes: [] };
	const counts = loaded.map(
		(rule) =>
			ran.counts.find((c) => c.id === rule.entry.id) ??
			uncounted(rule.entry.id, UNSUPPORTED_NOTE(rule.file.languageName)),
	);
	return { counts, notes: ran.notes };
};

/** Every ratchet in `ratchets` counted at `rev`, in order: a pattern by text search
    (ratchet-count.ts), a rule by ast-grep with its rule file read at `ruleRev(entry)`
    (`rev` when not given). */
export const countAllRatchets = (
	repo: GitRepo,
	rev: string | null,
	ratchets: readonly RatchetEntry[],
	ruleRev: (entry: RuleRatchetEntry) => string | null = () => rev,
): Counted => {
	const patterns = ratchets.flatMap((r) => ("pattern" in r ? [r] : []));
	const rules = ratchets.flatMap((r) => ("rule" in r ? [r] : []));
	const ruled =
		rules.length > 0
			? countRuleRatchets({
					repo,
					rev,
					jobs: rules.map((entry) => ({ entry, ruleRev: ruleRev(entry) })),
				})
			: { counts: [], notes: [] };
	const all = [...countRatchets(repo, rev, patterns), ...ruled.counts];
	const counts = ratchets.map(
		(r) => all.find((c) => c.id === r.id) as RatchetCount,
	);
	return { counts, notes: ruled.notes };
};
