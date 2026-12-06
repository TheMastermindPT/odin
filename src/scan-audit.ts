// scan-audit.ts — the opt-in `odin scan --audit` (scan.ts): one dependency
// vulnerability auditor, run from the repository root through spawn-tool.mjs (never a
// raw shell), its JSON report reduced to advisory ids and severities. It never runs
// without `--audit`, and it is the only part of `odin scan` that may use the network.
//
// It reads the working tree's CURRENT lockfiles, not the blobs of a range or the index:
// the auditors read files on disk, so `--audit` says what the checkout depends on now.
//
//   osv-scanner        when it is on PATH: v2 `scan source -r --format json .`, v1
//                      `--format json -r .` (from `--version`). Exit 0 clean, 1 vulns,
//                      128 no packages and anything else: unknown.
//   pnpm audit --json  else, for a root pnpm-lock.yaml
//   npm audit --json   else, for a root package-lock.json
//
// No auditor fits: `unknown`. A report counts only when it is a JSON object with no
// top-level `error` (offline, or without a lockfile, pnpm and npm exit 1 with a valid
// `{"error": ...}` and no advisories) and with its payload: `advisories` (pnpm),
// `vulnerabilities` (npm) or `results` (osv). Anything else, a timeout, an advisory id
// that is not an id or a severity that maps to none is `unknown` with a reason, never
// `ok`. No raw auditor text reaches the output: only ids that look like ids, severities
// from SEVERITIES and repository-relative lockfile paths.

import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";

export const SEVERITIES = [
	"critical",
	"high",
	"moderate",
	"low",
	"info",
] as const;
export type Severity = (typeof SEVERITIES)[number];
const BLOCKING: ReadonlySet<Severity> = new Set(["critical", "high"]);

/** What `data.audit` says. */
export type Audit = {
	readonly status: "off" | "ok" | "unknown";
	readonly auditor: string | null;
	readonly network: boolean;
	readonly reason: string | null;
};
export const AUDIT_OFF: Audit = {
	status: "off",
	auditor: null,
	network: false,
	reason: null,
};

/** One advisory on one lockfile. `upgrade` is the package to upgrade, only when the
    auditor names a package that looks like one and a fixed version. */
export type Advisory = {
	readonly file: string;
	readonly advisory: string;
	readonly severity: Severity;
	readonly blocking: boolean;
	readonly upgrade?: string;
};
export type AuditResult = {
	readonly audit: Audit;
	readonly advisories: Advisory[];
};

const NO_AUDITOR =
	"no supported auditor for this repository's lockfiles (install osv-scanner)";

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] =>
	(Array.isArray(value) ? value : []).filter(isObject);

/** What a report gave: its advisories, and what made it unknown (the first counts). */
type Reading = { advisories: Advisory[]; problems: string[] };

type Auditor = {
	readonly name: string;
	readonly bin: string;
	readonly args: readonly string[];
	readonly payload: string;
	readonly read: (report: Json, top: string) => Reading;
};

const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const GHSA = /GHSA(?:-[a-z0-9]{4}){3}/i;

/** A severity word (any case; `medium` is moderate), or null. */
const namedSeverity = (value: unknown): Severity | null => {
	if (typeof value !== "string") return null;
	const word = value.toLowerCase() === "medium" ? "moderate" : value;
	return SEVERITIES.find((s) => s === word.toLowerCase()) ?? null;
};

// CVSS bands, highest first; a score below the last is `info`.
const CVSS_BANDS: readonly (readonly [number, Severity])[] = [
	[9, "critical"],
	[7, "high"],
	[4, "moderate"],
	[0.1, "low"],
];

/** A CVSS base score (a number or its text), or null for none or anything else. */
const cvssScore = (value: unknown): number | null => {
	const given = typeof value === "number" || typeof value === "string";
	// A blank or whitespace-only text is no score (Number("  ") would read as 0).
	const score =
		given && String(value).trim() !== "" ? Number(value) : Number.NaN;
	return Number.isFinite(score) && Math.abs(score - 5) <= 5 ? score : null;
};

/** A CVSS base score as a severity, or null. */
const cvssSeverity = (value: unknown): Severity | null => {
	const score = cvssScore(value);
	if (score === null) return null;
	return CVSS_BANDS.find(([floor]) => score >= floor)?.[1] ?? "info";
};

// An npm-style package name (optionally scoped); anything else is never echoed.
const PACKAGE_NAME = /^(?:@[A-Za-z0-9._~-]{1,100}\/)?[A-Za-z0-9._~-]{1,214}$/;

/** The package a fix upgrades: `name` when it has a fixed version and looks like a
    package name; undefined otherwise. */
const upgradeOf = (name: unknown, fixed: boolean): string | undefined =>
	fixed && typeof name === "string" && PACKAGE_NAME.test(name)
		? name
		: undefined;

/** One advisory from an id and a severity, or the problem that keeps it out. */
const advisoryOf = (
	file: string,
	id: unknown,
	severity: Severity | null,
	upgrade?: string,
): Advisory | string => {
	const advisory = typeof id === "number" ? String(id) : id;
	if (typeof advisory !== "string" || !ADVISORY_ID.test(advisory))
		return "an advisory without a readable id";
	if (severity === null) return `advisory ${advisory} has no known severity`;
	return {
		file,
		advisory,
		severity,
		blocking: BLOCKING.has(severity),
		...(upgrade === undefined ? {} : { upgrade }),
	};
};

/** The advisories and problems of `results`, each an Advisory or a problem text. */
const readingOf = (results: readonly (Advisory | string)[]): Reading => ({
	advisories: results.filter((r): r is Advisory => typeof r !== "string"),
	problems: results.filter((r): r is string => typeof r === "string"),
});

/** True when a pnpm `patched_versions` names a fixed version (`<0.0.0` means none). */
const pnpmPatched = (patched: unknown): boolean =>
	typeof patched === "string" && patched.trim() !== "" && patched !== "<0.0.0";

/** pnpm 12: `advisories` maps an id to `{ id, github_advisory_id, severity,
    module_name, patched_versions, ... }`. */
const readPnpm = (report: Json): Reading =>
	readingOf(
		Object.values(report.advisories as Json).map((entry) =>
			isObject(entry)
				? advisoryOf(
						"pnpm-lock.yaml",
						entry.github_advisory_id ?? entry.id,
						namedSeverity(entry.severity),
						upgradeOf(entry.module_name, pnpmPatched(entry.patched_versions)),
					)
				: "an advisory that is not an object",
		),
	);

/** One npm advisory (a `via` object) and whether its package has a fix available. */
type NpmVia = { readonly via: Json; readonly fixed: boolean };

/** npm: `vulnerabilities` maps a package to `{ via: [...], fixAvailable }`, whose
    objects are the advisories (`source`, `name`, `url`, `severity`); a text `via` names
    another package. */
const readNpm = (report: Json): Reading => {
	const vias = Object.values(report.vulnerabilities as Json).flatMap(
		(entry): NpmVia[] =>
			isObject(entry)
				? objects(entry.via).map((via) => ({
						via,
						fixed: Boolean(entry.fixAvailable),
					}))
				: [{ via: {}, fixed: false }],
	);
	const unique = new Map(vias.map((item) => [String(item.via.source), item]));
	return readingOf(
		[...unique.values()].map(({ via, fixed }) =>
			advisoryOf(
				"package-lock.json",
				(typeof via.url === "string" && GHSA.exec(via.url)?.[0]) || via.source,
				namedSeverity(via.severity),
				upgradeOf(via.name, fixed),
			),
		),
	);
};

/** True when a path relative to the root is the root itself or outside it. */
const notInside = (rel: string): boolean =>
	rel === "" || rel.startsWith("..") || isAbsolute(rel);

/** The repository-relative `/` path of an osv source path, or null outside it. */
const repoPath = (top: string, path: unknown): string | null => {
	if (typeof path !== "string") return null;
	const rel = relative(top, resolve(top, path));
	return notInside(rel) ? null : rel.split(sep).join("/");
};

/** The severity of one osv group: its CVSS `max_severity`, else the first named
    `database_specific.severity` of its vulnerabilities. */
const groupSeverity = (
	group: Json,
	vulns: readonly Json[],
): Severity | null => {
	const ids = Array.isArray(group.ids) ? group.ids : [];
	const named = vulns
		.filter((v) => ids.includes(v.id))
		.map((v) =>
			namedSeverity(
				isObject(v.database_specific) ? v.database_specific.severity : null,
			),
		)
		.find((s) => s !== null);
	return cvssSeverity(group.max_severity) ?? named ?? null;
};

/** True when one osv vulnerability names a fixed version in any affected range. */
const osvFixed = (vuln: Json): boolean =>
	objects(vuln.affected).some((affected) =>
		objects(affected.ranges).some((range) =>
			objects(range.events).some((event) => typeof event.fixed === "string"),
		),
	);

/** The advisories of one osv package: one per alias group (each vulnerability its own
    group when the report has none). */
const osvPackage = (file: string, pkg: Json): (Advisory | string)[] => {
	const vulns = objects(pkg.vulnerabilities);
	const groups = Array.isArray(pkg.groups)
		? objects(pkg.groups)
		: vulns.map((v) => ({ ids: [v.id] }));
	const name = isObject(pkg.package) ? pkg.package.name : undefined;
	return groups.map((group) => {
		const ids: unknown[] = Array.isArray(group.ids) ? group.ids : [];
		const fixed = vulns.some((v) => ids.includes(v.id) && osvFixed(v));
		return advisoryOf(
			file,
			ids[0],
			groupSeverity(group, vulns),
			upgradeOf(name, fixed),
		);
	});
};

/** osv-scanner: `results[].source.path`, `results[].packages[].groups`. */
const readOsv = (report: Json, top: string): Reading =>
	readingOf(
		objects(report.results).flatMap((result) => {
			const source = isObject(result.source) ? result.source.path : undefined;
			const file = repoPath(top, source);
			if (file === null)
				return ["osv-scanner named a lockfile outside the repository"];
			return objects(result.packages).flatMap((pkg) => osvPackage(file, pkg));
		}),
	);

const PNPM: Auditor = {
	name: "pnpm audit",
	bin: "pnpm",
	args: ["audit", "--json"],
	payload: "advisories",
	read: readPnpm,
};
const NPM: Auditor = {
	name: "npm audit",
	bin: "npm",
	args: ["audit", "--json"],
	payload: "vulnerabilities",
	read: readNpm,
};
const osvAuditor = (major: number): Auditor => ({
	name: "osv-scanner",
	bin: "osv-scanner",
	args:
		major >= 2
			? ["scan", "source", "-r", "--format", "json", "."]
			: ["--format", "json", "-r", "."],
	payload: "results",
	read: readOsv,
});

type Run = ReturnType<typeof spawnToolSync>;
const MAX_REPORT_BYTES = 64 * 1024 * 1024;

/** One audit: the repository root it runs from and the seconds a tool may take. */
type Job = { readonly top: string; readonly seconds: number };

const run = (job: Job, bin: string, args: readonly string[]): Run =>
	spawnToolSync(bin, args, {
		cwd: job.top,
		encoding: "utf-8",
		timeout: job.seconds * 1000,
		maxBuffer: MAX_REPORT_BYTES,
		windowsHide: true,
	});

const errorCode = (res: Run): string | undefined =>
	(res.error as NodeJS.ErrnoException | undefined)?.code;

const unknown = (
	who: Pick<Audit, "auditor" | "network">,
	reason: string,
): AuditResult => ({
	audit: { status: "unknown", ...who, reason },
	advisories: [],
});

/** Why a run never finished: timed out, not launched or stopped; null when it did. */
const launchProblem = (auditor: Auditor, res: Run, job: Job): string | null => {
	const code = errorCode(res);
	if (code === "ETIMEDOUT")
		return `${auditor.name} timed out after ${job.seconds} s`;
	if (res.error) return `${auditor.name} could not run (${code ?? "error"})`;
	return res.status === null
		? `${auditor.name} was stopped by ${String(res.signal)}`
		: null;
};

/** Why an exit status gives no report to read; null for 0 and 1. */
const exitProblem = (
	auditor: Auditor,
	status: number | null,
): string | null => {
	if (status === 0 || status === 1) return null;
	return auditor.bin === "osv-scanner" && status === 128
		? "osv-scanner found no packages to scan"
		: `${auditor.name} exited ${String(status)}`;
};

/** The JSON of `text`, or undefined when it is not JSON. */
const jsonOf = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};

/** The report of a run's stdout, or why it is not one. */
const reportOf = (auditor: Auditor, res: Run): Json | string => {
	const report = jsonOf(res.stdout);
	if (!isObject(report)) return `${auditor.name} printed no JSON report`;
	if (report.error !== undefined)
		return `${auditor.name} reported an error instead of a report (offline, or no lockfile?)`;
	const payload = report[auditor.payload];
	const ok =
		auditor.payload === "results" ? Array.isArray(payload) : isObject(payload);
	return ok ? report : `${auditor.name} report has no ${auditor.payload}`;
};

/** The problems of a reading, with one more when the auditor exited 1 (vulnerabilities
    found) yet listed nothing: a report that contradicts its exit is not clean. */
const problemsOf = (auditor: Auditor, res: Run, reading: Reading): string[] => {
	const listed = reading.advisories.length + reading.problems.length;
	const silent = res.status === 1 && listed === 0;
	return silent
		? [`${auditor.name} exited 1 but listed no advisory`]
		: reading.problems;
};

/** Runs `auditor` and reads its report. */
const audited = (job: Job, auditor: Auditor): AuditResult => {
	const res = run(job, auditor.bin, auditor.args);
	const who = { auditor: auditor.name, network: Boolean(res.pid) };
	const problem =
		launchProblem(auditor, res, job) ?? exitProblem(auditor, res.status);
	if (problem !== null) return unknown(who, problem);
	const report = reportOf(auditor, res);
	if (typeof report === "string") return unknown(who, report);
	const reading = auditor.read(report, job.top);
	const [reason = null] = problemsOf(auditor, res, reading);
	return {
		audit: { status: reason === null ? "ok" : "unknown", ...who, reason },
		advisories: reading.advisories,
	};
};

const OSV_VERSION = /(\d+)\.\d+\.\d+/;

/** The osv-scanner to run, "absent" when none is on PATH, or why its version could not
    be read. */
const osvOnPath = (job: Job): Auditor | "absent" | string => {
	const res = run(job, "osv-scanner", ["--version"]);
	if (errorCode(res) === "ENOENT") return "absent";
	const major =
		res.status === 0 ? OSV_VERSION.exec(res.stdout)?.[1] : undefined;
	if (major === undefined) return "osv-scanner --version gave no version";
	return osvAuditor(Number(major));
};

// The package managers, by the root lockfile they audit, in the order they are tried.
const PACKAGE_MANAGERS = [
	[PNPM, "pnpm-lock.yaml"],
	[NPM, "package-lock.json"],
] as const;

/** The audit of the repository at `top`, each tool given `seconds` to answer. */
export const runAudit = (top: string, seconds: number): AuditResult => {
	const job = { top, seconds };
	const osv = osvOnPath(job);
	if (typeof osv !== "string") return audited(job, osv);
	if (osv !== "absent")
		return unknown({ auditor: "osv-scanner", network: false }, osv);
	const manager = PACKAGE_MANAGERS.find(([, lockfile]) =>
		existsSync(join(top, lockfile)),
	);
	return manager === undefined
		? unknown({ auditor: null, network: false }, NO_AUDITOR)
		: audited(job, manager[0]);
};
