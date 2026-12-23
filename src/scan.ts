// scan.ts — `odin scan`: a read-only secrets / PII gate, as a judging command. Exactly
// one mode (scan-git.ts says what each reads):
//   --range <A..B | A...B>   only the lines the range adds
//   --all                    every blob tracked at HEAD
//   --staged                 the index, never the working tree
//
// A finding is `{ file, line, rule_id, suppressed }` (an advisory adds `advisory`,
// `severity` and `blocking`), `line` 1-based in the new
// file or null for a finding about the whole file. The matched value and the line's
// text never appear in any output: rules (secret-rules.mjs) answer only with their id.
// A blob that cannot be read is `unreadable`; one over 2 MiB is `too-large`, sized
// before it is read; a binary blob (a NUL in its first 8000 bytes) is skipped and
// counted. A tracked link is checked by its path only (a link named `.env` is a
// tracked-env-file); its blob is never read. `.odin/config.json` `secrets.allow` entries mark findings suppressed; they
// stay listed and counted. One finding per (file, line, rule_id, advisory), sorted that way.
//
// Dependencies: `--range` and `--staged` also check lockfile drift (scan-drift.ts), a
// `lockfile-drift` finding. `--audit [--audit-timeout <seconds>]` (default 120) opts
// into one vulnerability auditor (scan-audit.ts): each advisory is a
// `vulnerable-dependency` finding with `advisory`, `severity` and `blocking` (high or
// critical), and `data.audit` says whether it ran and how it went; without `--audit` it
// is `off` and nothing runs.
//
// Verdict, first match wins:
//   1. a broken call, an invalid .odin/config.json, an unreadable ODIN_PRIVATE_TERMS or
//      an invalid --audit-timeout -> broken, exit 2, data null
//   2. any unsuppressed blocking finding of a real rule (every finding but a
//      non-blocking advisory) -> changes-required, exit 1
//   3. any unreadable or too-large blob, or an audit that is unknown -> uncertain, exit 0
//   4. otherwise -> acceptable, exit 0

import { looksBinary } from "../skills/_shared/lane.mjs";
import {
	allowsFinding,
	loadOdinConfig,
	type SecretAllowEntry,
	sharedNote,
} from "../skills/_shared/odin-config.mjs";
import {
	privateTermPattern,
	privateTerms,
} from "../skills/_shared/odin-issue.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import {
	lineRuleIds,
	pathRuleIds,
	SECRET_RULE_IDS,
	UNCHECKED_RULE_IDS,
} from "../skills/_shared/secret-rules.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitProblem, runGit } from "./git.ts";
import {
	type Advisory,
	AUDIT_OFF,
	type Audit,
	runAudit,
	SEVERITIES,
	type Severity,
} from "./scan-audit.ts";
import { lockfileDrift } from "./scan-drift.ts";
import { fixesOf, isBlocking, upgradeKey } from "./scan-fixes.ts";
import {
	addedLines,
	blobSizes,
	type GitRepo,
	MAX_BLOB_BYTES,
	readBlobs,
	type ScanMode,
	type Target,
	targetsOf,
} from "./scan-git.ts";

const USAGE =
	"odin scan --range <A..B | A...B> | --all | --staged [--audit [--audit-timeout <seconds>]]";

// The statuses whose new path is checked against the path rules (never D).
const PATH_STATUSES = new Set(["A", "M", "C", "R", "T"]);
const UNCHECKED: readonly string[] = UNCHECKED_RULE_IDS;
const DEFAULT_AUDIT_SECONDS = 120;

type Hit = {
	readonly file: string;
	readonly line: number | null;
	readonly rule_id: string;
	readonly advisory?: string;
	readonly severity?: Severity;
	readonly blocking?: boolean;
};
type Finding = Hit & { readonly suppressed: boolean };

const RULE_ID = schema.oneOfValues([...SECRET_RULE_IDS, ...UNCHECKED]);

const FINDING = schema.object(
	{
		file: schema.string(),
		line: schema.oneOf(schema.integer(), schema.null()),
		rule_id: RULE_ID,
		suppressed: schema.boolean(),
		advisory: schema.string(),
		severity: schema.oneOfValues(SEVERITIES),
		blocking: schema.boolean(),
	},
	["file", "line", "rule_id", "suppressed"],
);

const FIX = schema.object(
	{
		file: schema.string(),
		rule_id: RULE_ID,
		advisory: schema.string(),
		fix: schema.string(),
		allow: schema.object({
			path: schema.string(),
			rule_id: RULE_ID,
			reason: schema.string(),
		}),
	},
	["file", "rule_id", "fix", "allow"],
);

const NULLABLE_STRING = schema.oneOf(schema.string(), schema.null());

const DATA_SCHEMA = schema.object({
	mode: schema.oneOfValues(["range", "all", "staged"]),
	range: NULLABLE_STRING,
	files: schema.integer(),
	binary_skipped: schema.integer(),
	findings: schema.array(FINDING),
	fixes: schema.array(FIX),
	counts: schema.object({
		findings: schema.integer(),
		suppressed: schema.integer(),
		unchecked: schema.integer(),
		non_blocking: schema.integer(),
	}),
	audit: schema.object({
		status: schema.oneOfValues(["off", "ok", "unknown"]),
		auditor: NULLABLE_STRING,
		network: schema.boolean(),
		reason: NULLABLE_STRING,
	}),
});

const RANGE = /^.+?\.{2,3}.+$/;

/** The range of `--range`: `A..B` or `A...B`, never starting with `-`. */
const rangeOf = (spec: string): string => {
	if (spec.startsWith("-"))
		throw new UsageError("--range must not start with -");
	if (!RANGE.test(spec)) throw new UsageError("--range needs A..B or A...B");
	return spec;
};

const SECONDS = /^[1-9]\d*$/;

/** The one value of a flag given at most once; a UsageError for a repeat. */
const once = <T>(values: readonly T[], flag: string): T | undefined => {
	if (values.length > 1) throw new UsageError(`give ${flag} once`);
	return values[0];
};

/** The seconds of an `--audit-timeout` value; a UsageError unless a positive integer. */
const secondsOf = (timeout: string): number => {
	const seconds = Number(timeout);
	const valid = SECONDS.test(timeout) && Number.isSafeInteger(seconds * 1000);
	if (!valid)
		throw new UsageError(
			"--audit-timeout must be a whole number of seconds above 0",
		);
	return seconds;
};

/** The seconds `--audit` gives its auditor, or null without `--audit`; a UsageError for
    a repeated flag, a timeout without `--audit` or one that is not a positive integer. */
const auditSecondsOf = (
	audit: readonly boolean[],
	timeouts: readonly string[],
): number | null => {
	const asked = once(audit, "--audit") !== undefined;
	const timeout = once(timeouts, "--audit-timeout");
	if (!asked && timeout !== undefined)
		throw new UsageError("--audit-timeout needs --audit");
	if (!asked) return null;
	return timeout === undefined ? DEFAULT_AUDIT_SECONDS : secondsOf(timeout);
};

type Call = { readonly mode: ScanMode; readonly auditSeconds: number | null };

/** The one mode of a call and its audit; a UsageError for none, several or a bad range
    or audit timeout. */
const parseScanCall = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, {
		range: { type: "string", multiple: true },
		all: { type: "boolean" },
		staged: { type: "boolean" },
		audit: { type: "boolean", multiple: true },
		"audit-timeout": { type: "string", multiple: true },
	});
	requirePositionals(positionals, 0, "nothing");
	const ranges = values.range ?? [];
	const given =
		ranges.length +
		Number(values.all ?? false) +
		Number(values.staged ?? false);
	if (given !== 1)
		throw new UsageError("give exactly one of --range, --all or --staged");
	const auditSeconds = auditSecondsOf(
		values.audit ?? [],
		values["audit-timeout"] ?? [],
	);
	const [range] = ranges;
	const mode: ScanMode =
		range !== undefined
			? { kind: "range", spec: rangeOf(range) }
			: { kind: values.all ? "all" : "staged" };
	return { mode, auditSeconds };
};

/** The real top folder of the repository `cwd` is in. */
const topOf = (cwd: string): string => {
	const top = runGit(cwd, ["rev-parse", "--show-toplevel"]);
	if (!top.ok) throw new Error(`not in a git repository: ${gitProblem(top)}`);
	return realPath(top.stdout.trim());
};

type Scan = { hits: Hit[]; files: number; binary: number };

type Reader = {
	readonly repo: GitRepo;
	readonly sizes: Map<string, number | null>;
	readonly blobs: Map<string, Buffer | null>;
	readonly terms: readonly RegExp[];
};

/** The lines of a target to check: "all" when every line is new, else the ones its
    diff adds; null when that diff cannot be read. */
const linesToCheck = (
	repo: GitRepo,
	target: Target,
): Set<number> | "all" | null =>
	target.oldOid === null
		? "all"
		: addedLines(repo, { ...target, oldOid: target.oldOid });

/** The content hits of `text` on `lines`. */
const contentHits = (
	file: string,
	text: string,
	lines: Set<number> | "all",
	terms: readonly RegExp[],
): Hit[] =>
	text.split("\n").flatMap((line, i) =>
		lines === "all" || lines.has(i + 1)
			? lineRuleIds(line, terms).map((rule_id) => ({
					file,
					line: i + 1,
					rule_id,
				}))
			: [],
	);

/** What one target's blob says: its content hits, unreadable, too-large or binary. */
const blobHits = (target: Target, reader: Reader): Hit[] | "binary" => {
	const unchecked = (rule_id: string): Hit[] => [
		{ file: target.path, line: null, rule_id },
	];
	const size = reader.sizes.get(target.oid) ?? null;
	if (size !== null && size > MAX_BLOB_BYTES) return unchecked("too-large");
	const bytes = size === null ? null : (reader.blobs.get(target.oid) ?? null);
	if (bytes === null) return unchecked("unreadable");
	if (looksBinary(bytes)) return "binary";
	const lines = linesToCheck(reader.repo, target);
	if (lines === null) return unchecked("unreadable");
	return contentHits(target.path, bytes.toString("utf-8"), lines, reader.terms);
};

/** The path-rule hits of `target`; none for a status that is not checked. */
const pathHits = (target: Target): Hit[] =>
	PATH_STATUSES.has(target.status)
		? pathRuleIds(target.path).map((rule_id) => ({
				file: target.path,
				line: null,
				rule_id,
			}))
		: [];

/** The targets a scan checks: every file, and a link only when a path rule names it
    (its blob is a target path, never content). */
const checkedTargets = (targets: readonly Target[]): Target[] =>
	targets.filter((t) => !t.link || pathRuleIds(t.path).length > 0);

/** Every hit of `targets`, before suppression. A link's blob is never sized or read. */
const scanTargets = (
	repo: GitRepo,
	targets: readonly Target[],
	terms: readonly RegExp[],
): Scan => {
	const sizes = blobSizes(
		repo,
		targets.flatMap((t) => (t.link ? [] : [t.oid])),
	);
	const small = [...sizes].flatMap(([oid, size]) =>
		size !== null && size <= MAX_BLOB_BYTES ? [{ oid, size }] : [],
	);
	const reader = { repo, sizes, blobs: readBlobs(repo, small), terms };
	const scan: Scan = { hits: [], files: targets.length, binary: 0 };
	for (const target of targets) {
		scan.hits.push(...pathHits(target));
		if (target.link) continue;
		const hits = blobHits(target, reader);
		if (hits === "binary") scan.binary++;
		else scan.hits.push(...hits);
	}
	return scan;
};

const order = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

const byFileLineRule = (a: Hit, b: Hit): number => {
	if (a.file !== b.file) return order(a.file, b.file);
	if (a.line !== b.line) return (a.line ?? 0) - (b.line ?? 0);
	if (a.rule_id !== b.rule_id) return order(a.rule_id, b.rule_id);
	return order(a.advisory ?? "", b.advisory ?? "");
};

/** The hit of one advisory: a finding about its whole lockfile (its `upgrade` is only
    for data.fixes, never a finding field). */
const advisoryHit = ({ file, upgrade: _, ...advisory }: Advisory): Hit => ({
	file,
	line: null,
	rule_id: "vulnerable-dependency",
	...advisory,
});

/** The package each advisory upgrades, by `upgradeKey`. */
const upgradesOf = (advisories: readonly Advisory[]): Map<string, string> =>
	new Map(
		advisories.flatMap((a) =>
			a.upgrade === undefined
				? []
				: [[upgradeKey(a.file, a.advisory), a.upgrade] as const],
		),
	);

/** `hits` once each, sorted, each marked suppressed when an allow entry covers it. */
const findingsOf = (
	hits: readonly Hit[],
	allow: readonly SecretAllowEntry[],
): Finding[] => {
	const unique = new Map(
		hits.map((hit) => [
			`${hit.file}\0${hit.line}\0${hit.rule_id}\0${hit.advisory ?? ""}`,
			hit,
		]),
	);
	return [...unique.values()].sort(byFileLineRule).map((hit) => ({
		...hit,
		suppressed: allowsFinding(allow, hit.file, hit.rule_id),
	}));
};

/** The verdict of `findings` and the audit (rules 2-4 of the header). */
const verdictOf = (findings: readonly Finding[], audit: Audit) => {
	const unchecked = findings.some((f) => UNCHECKED.includes(f.rule_id));
	// A finding without `blocking` (every one but an advisory) blocks.
	if (findings.some(isBlocking))
		return { verdict: "changes-required", exitCode: 1 } as const;
	if (unchecked || audit.status === "unknown")
		return { verdict: "uncertain", exitCode: 0 } as const;
	return { verdict: "acceptable", exitCode: 0 } as const;
};

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

type Counts = {
	readonly findings: number;
	readonly suppressed: number;
	readonly unchecked: number;
	readonly non_blocking: number;
};

const countsOf = (findings: readonly Finding[]): Counts => ({
	findings: findings.length,
	suppressed: findings.filter((f) => f.suppressed).length,
	unchecked: findings.filter((f) => UNCHECKED.includes(f.rule_id)).length,
	non_blocking: findings.filter((f) => f.blocking === false).length,
});

/** `scan --all: 2 findings (1 suppressed, 1 not checked, 1 non-blocking) in 14 files`. */
const summaryOf = (mode: ScanMode, files: number, counts: Counts): string => {
	const where =
		mode.kind === "range" ? `--range ${mode.spec}` : `--${mode.kind}`;
	const notes = [
		...(counts.suppressed > 0 ? [`${counts.suppressed} suppressed`] : []),
		...(counts.unchecked > 0 ? [`${counts.unchecked} not checked`] : []),
		...(counts.non_blocking > 0 ? [`${counts.non_blocking} non-blocking`] : []),
	];
	const detail = notes.length > 0 ? ` (${notes.join(", ")})` : "";
	return `scan ${where}: ${plural(counts.findings, "finding")}${detail} in ${plural(files, "file")}`;
};

export const scanCommand: Command = {
	name: "scan",
	summary:
		"Check a range's added lines, HEAD's files or the index for secrets, tracked env files, personal paths, private terms and lockfile drift; --audit opts into a dependency vulnerability auditor; never prints a value; read-only.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { mode, auditSeconds } = parseScanCall(args);
		const terms = privateTerms().map(privateTermPattern);
		const top = topOf(cwd);
		const { allow } = loadOdinConfig(top).secrets;
		const repo = { top };
		const targets = targetsOf(repo, mode);
		const scan = scanTargets(repo, checkedTargets(targets), terms);
		const drift = lockfileDrift(repo, mode, targets);
		const { audit, advisories } =
			auditSeconds === null
				? { audit: AUDIT_OFF, advisories: [] }
				: runAudit(top, auditSeconds);
		const hits = [...scan.hits, ...drift.hits, ...advisories.map(advisoryHit)];
		const findings = findingsOf(hits, allow);
		const counts = countsOf(findings);
		return {
			status: "ok",
			...verdictOf(findings, audit),
			summary: summaryOf(mode, scan.files, counts),
			data: {
				mode: mode.kind,
				range: mode.kind === "range" ? mode.spec : null,
				files: scan.files,
				binary_skipped: scan.binary,
				findings,
				fixes: fixesOf(findings, {
					upgrades: upgradesOf(advisories),
					lockfiles: drift.lockfiles,
				}),
				counts,
				audit,
			},
			diagnostics: [
				...drift.diagnostics,
				...(allow.length > 0 ? sharedNote(top) : []),
			],
		};
	},
};
