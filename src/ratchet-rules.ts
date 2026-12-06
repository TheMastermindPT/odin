// ratchet-rules.ts: what `odin ratchet` and the Evidence Card's ratchets gate count for
// a rule entry `{ id, rule, paths }` (Graduate-to-Rule S1), from git only:
//   - the rule file is read from git at its policy revision (R1): HEAD for `odin
//     ratchet`, the merge-base or the head in the Evidence Card. One not committed
//     there, a link, or a file rule-file.ts rejects throws (broken);
//   - the blobs committed at `rev` that a rule's language and paths match are exported
//     flat into a temp folder (TEMP_PREFIX.rules) by rule-export.ts: each as
//     `f<n>.<ext>`, with an index back to its git path, so every git path survives.
//     What it cannot write (a link, a `.` or `..` part, binary, too large, unreadable)
//     is named in `unsure`, never counted clean;
//   - every runnable rule runs in ONE `ast-grep scan -c <tmp>/sgconfig.yml
//     --json=compact .` (ast-grep-run.ts), each rule's copy `r<n>.yml` scoped to the
//     exact flat names of its files, its `metadata.odin.allow` files in `ignores`. A hit
//     on a file Odin did not export, for a rule Odin did not write, or on a file outside
//     the rule's own is broken, never dropped; only an allowed file is left out. The
//     scan's `--inspect summary` must say it scanned every exported file and skipped
//     none, or the run is broken; a scan that prints no summary leaves every rule
//     uncounted (uncertain). The folder is removed after the run (temp-folder.ts):
//     one that cannot be is a `cleanup:` diagnostic, never the result;
//   - a rule in a language Odin cannot run, and every rule when ast-grep is missing, is
//     `uncounted` (uncertain), never 0 hits; a failed run or output Odin cannot read
//     throws (broken);
//   - a run over 5 s adds a `slow` note naming the ms and the rule count (D4).
// countAllRatchets counts pattern and rule entries together, in config order.
//
// Importable: countRuleRatchets, countAllRatchets, and the RuleRun, RuleDeps and Counted
// types.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	matchesGlob,
	type RatchetEntry,
	type RuleRatchetEntry,
} from "../skills/_shared/odin-config.mjs";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { firstLine, runAstGrep } from "./ast-grep-run.ts";
import { fileAt } from "./git-rev.ts";
import { countRatchets, type RatchetCount } from "./ratchet-count.ts";
import { exportFlat, extOf, type FlatExport } from "./rule-export.ts";
import {
	compiledRule,
	parseRuleFile,
	type RuleFile,
	UNSUPPORTED_NOTE,
} from "./rule-file.ts";
import { type GitRepo, treeTargets } from "./scan-git.ts";
import { inTempFolder } from "./temp-folder.ts";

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
const NO_IGNORE = [
	"hidden",
	"dot",
	"exclude",
	"global",
	"parent",
	"vcs",
].flatMap((kind) => ["--no-ignore", kind]);
/** One rule file read for its entry. */
type Loaded = { readonly entry: RuleRatchetEntry; readonly file: RuleFile };

/** A loaded rule whose language Odin runs, with the flat names it scans and the git
    paths it could not. */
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
	const ext = extOf(path);
	return (
		ext !== null &&
		(file.language?.exts.includes(ext) ?? false) &&
		entry.paths.some((glob) => matchesGlob(glob, path))
	);
};

const scopeOf = (
	rule: Loaded,
	paths: readonly string[],
	exported: FlatExport,
): Scoped => {
	const mine = paths.filter((path) => wants(rule, path));
	const allowed = (path: string) =>
		rule.file.allow.some(({ path: glob }) => matchesGlob(glob, path));
	const flat = (keep: (path: string) => boolean) =>
		new Set(
			mine.flatMap((path) => {
				const name = exported.flatOf.get(path);
				return name !== undefined && keep(path) ? [name] : [];
			}),
		);
	return {
		...rule,
		files: flat(() => true),
		ignores: flat(allowed),
		unsure: mine.filter((path) => exported.unsure.has(path)),
	};
};

/** Writes the sgconfig and each rule's scoped copy; returns the sgconfig's path. */
const writeConfig = (dir: string, rules: readonly Scoped[]): string => {
	mkdirSync(join(dir, "rules"), { recursive: true });
	for (const [n, rule] of rules.entries())
		writeFileSync(
			join(dir, "rules", `r${n}.yml`),
			compiledRule(rule.file, {
				files: [...rule.files],
				ignores: [...rule.ignores],
			}),
		);
	const config = join(dir, "sgconfig.yml");
	writeFileSync(config, "ruleDirs:\n  - rules\n");
	return config;
};

/** One hit: the rule, the file as ast-grep names it, and its 0-based line. */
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

/** The hit's rule, or a throw when Odin wrote no rule by that id. */
const ruleOfHit = (
	byId: ReadonlyMap<string, Scoped>,
	{ ruleId }: Hit,
): Scoped => {
	const rule = byId.get(ruleId);
	if (rule === undefined)
		throw new Error(`ast-grep reported a rule Odin did not write: ${ruleId}`);
	return rule;
};

/** The hit's git path, or a throw when Odin exported no file by that name. */
const pathOfHit = (exported: FlatExport, { file }: Hit): string => {
	const path = exported.pathOf.get(file);
	if (path === undefined)
		throw new Error(`ast-grep reported a file Odin did not export: ${file}`);
	return path;
};

/** Each hit placed at its git path; an allowed one left out. A hit Odin cannot place
    throws: a rule it did not write, a file it did not export, or one outside the
    rule's own files. */
const placed = (
	hits: readonly Hit[],
	rules: readonly Scoped[],
	exported: FlatExport,
): Hit[] => {
	const byId = new Map(rules.map((rule) => [rule.entry.id, rule]));
	return hits.flatMap((hit) => {
		const rule = ruleOfHit(byId, hit);
		const path = pathOfHit(exported, hit);
		if (rule.ignores.has(hit.file)) return [];
		if (!rule.files.has(hit.file))
			throw new Error(
				`ast-grep reported ${path} for ${hit.ruleId}, outside its files`,
			);
		return [{ ...hit, file: path }];
	});
};

const countOf = (rule: Scoped, hits: readonly Hit[]): RatchetCount => {
	const mine = hits.filter((hit) => hit.ruleId === rule.entry.id).sort(byPlace);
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
): RatchetCount => ({
	id,
	count: null,
	where: [],
	unsure,
	uncounted: why,
});

const SUMMARY =
	/^sg: summary\|file: scannedFileCount=(\d+),skippedFileCount=(\d+)$/m;

const UNPROVEN =
	"cannot prove every file was scanned (ast-grep printed no file summary)";

/** Why the scan cannot be shown to cover all `exported` files (no file summary: every
    rule is uncounted), or null when it does. Throws when the summary says it scanned
    another number of files or skipped one: a file skipped silently would be counted
    clean. */
const unproven = (stderr: string, exported: number): string | null => {
	const summary = SUMMARY.exec(stderr);
	if (summary === null) return UNPROVEN;
	const [scanned, skipped] = [Number(summary[1]), Number(summary[2])];
	if (scanned !== exported || skipped !== 0)
		throw new Error(
			`ast-grep scanned ${scanned} file(s) and skipped ${skipped}; Odin exported ${exported}`,
		);
	return null;
};

/** A scan's hits, and why it cannot be shown to cover every exported file (null: it
    does). */
type Scanned = { readonly hits: Hit[]; readonly unproven: string | null };

/** The scan, or null when ast-grep is missing; a failed run, or one whose summary does
    not match the `exported` files, throws. */
const scan = (
	dir: string,
	config: string,
	exported: number,
): Scanned | null => {
	const run = runAstGrep(
		[
			"scan",
			"-c",
			config,
			"--json=compact",
			"--inspect",
			"summary",
			...NO_IGNORE,
			".",
		],
		join(dir, "tree"),
	);
	if (run.kind === "missing") return null;
	if (run.status !== 0 && run.status !== 1)
		throw new Error(
			`ast-grep scan failed: exit ${run.status}: ${firstLine(run.stderr) || "(no stderr)"}`,
		);
	const hits = hitsOf(run.stdout);
	return { hits, unproven: unproven(run.stderr, exported) };
};

/** Each runnable rule counted in one scan, with the run's notes. */
/** Each runnable rule counted in one scan inside the temp folder `dir`. */
const countIn = (
	dir: string,
	run: RuleRun,
	rules: readonly Loaded[],
	deps: RuleDeps,
): Counted => {
	const tree = join(dir, "tree");
	mkdirSync(tree);
	const targets = (
		run.rev === null ? [] : treeTargets(run.repo, run.rev)
	).filter((t) => rules.some((rule) => wants(rule, t.path)));
	const exported = exportFlat(run.repo, targets, tree);
	const paths = targets.map((t) => t.path);
	const scoped = rules.map((rule) => scopeOf(rule, paths, exported));
	const config = writeConfig(join(dir, "odin"), scoped);
	const start = deps.now();
	const scanned = scan(dir, config, exported.pathOf.size);
	const ms = Math.round(deps.now() - start);
	const all = (why: string) =>
		scoped.map((rule) => uncounted(rule.entry.id, why, rule.unsure));
	if (scanned === null) return { counts: all(UNAVAILABLE), notes: [] };
	const notes =
		ms > SLOW_MS
			? [`slow: ast-grep took ${ms} ms for ${rules.length} rule(s)`]
			: [];
	const mine = placed(scanned.hits, scoped, exported);
	if (scanned.unproven !== null)
		return { counts: all(scanned.unproven), notes };
	return { counts: scoped.map((rule) => countOf(rule, mine)), notes };
};

/** Each runnable rule counted in one scan, with the run's notes and the temp
    folder's cleanup diagnostics. */
const runRules = (
	run: RuleRun,
	rules: readonly Loaded[],
	deps: RuleDeps,
): Counted => {
	const { value, cleanup } = inTempFolder(TEMP_PREFIX.rules, (dir) =>
		countIn(dir, run, rules, deps),
	);
	return { counts: value.counts, notes: [...value.notes, ...cleanup] };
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
    (`rev` when not given), timed by `deps.now`. */
export const countAllRatchets = (
	repo: GitRepo,
	rev: string | null,
	ratchets: readonly RatchetEntry[],
	ruleRev: (entry: RuleRatchetEntry) => string | null = () => rev,
	deps: RuleDeps = DEFAULT_DEPS,
): Counted => {
	const patterns = ratchets.flatMap((r) => ("pattern" in r ? [r] : []));
	const rules = ratchets.flatMap((r) => ("rule" in r ? [r] : []));
	const ruled =
		rules.length > 0
			? countRuleRatchets(
					{
						repo,
						rev,
						jobs: rules.map((entry) => ({ entry, ruleRev: ruleRev(entry) })),
					},
					deps,
				)
			: { counts: [], notes: [] };
	const all = [...countRatchets(repo, rev, patterns), ...ruled.counts];
	const counts = ratchets.map(
		(r) => all.find((c) => c.id === r.id) as RatchetCount,
	);
	return { counts, notes: ruled.notes };
};
