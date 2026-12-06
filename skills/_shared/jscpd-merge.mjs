// jscpd-merge.mjs — the single owner of how odin combines several jscpd/cpd reports of the
// same tree into one clone list.
//
// Why two reports exist at all: on TypeScript, neither of cpd's readers is complete (5.0.11-5.4.3).
// The `javascript` reader (with --formats-exts "javascript:ts,tsx,mts,cts,jsx") finds the
// most clones; cpd's own `typescript` reader counts the same code as fewer tokens, so the
// same clone falls under --min-tokens (22 vs 48 clones on one real lib/). But in annotated
// files the javascript reader counts comment words as code, so a copy that gained a comment
// splits into halves too small to report — clones only the typescript reader finds (24-34
// per real repo). Running both and merging here is what recovers both sets.
//
// Merge rule: clones are matched ACROSS reports only — never within one. cpd itself reports
// adjacent blocks that share a boundary line as separate clones, and those stay separate.
// A clone from a later report is the SAME clone as an earlier-report clone when both join
// the same two files and their line ranges overlap on both sides (in either orientation).
// It replaces that clone when it overlaps exactly one and spans more lines (then more
// tokens); it is dropped when an earlier clone already covers it; otherwise it is added.
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/jscpd-merge.mjs" [--root <scan-root>] <report.json>...
//
// jscpd names each file relative to the root it scanned. A `--root <dir>` applies to every
// report after it (until the next --root) and rewrites those clone paths to repo-relative
// POSIX, so they can meet the review manifest. A relative path is read from the scan root
// when that file exists (so `src/src/x.ts` under `--root src` is found); otherwise a path
// already under the root is left as it is. An absolute path is resolved (links, 8.3
// names) first. A path that leaves the repo is BROKEN, never merged, and so is a --root
// run outside a git repository (no cwd stands in for the top).
//
// Prints { duplicates, passes: [{ report, clones }] } as JSON on stdout. Per
// degrade-distinguishes-broken, a missing, unreadable or malformed report is never merged
// as if it were empty: the CLI prints `jscpd-merge: BROKEN <path>: <cause>` on stderr and
// exits 2 with no stdout.
//
// Importable: mergeCpdReports, rerootClones.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realPath } from "./real-path.mjs";

const overlaps = (a, b) =>
	a.name === b.name && a.start <= b.end && b.start <= a.end;

/** True when two clones join the same two file regions, whichever side cpd listed first. */
const sameClone = (x, y) =>
	(overlaps(x.firstFile, y.firstFile) &&
		overlaps(x.secondFile, y.secondFile)) ||
	(overlaps(x.firstFile, y.secondFile) && overlaps(x.secondFile, y.firstFile));

/** True when `a` should win over `b`: more lines, then more tokens. */
const isLarger = (a, b) =>
	a.lines > b.lines ||
	(a.lines === b.lines && (a.tokens ?? 0) > (b.tokens ?? 0));

/** Fold one later report into `kept` (clones from earlier reports only). */
function foldReport(kept, duplicates) {
	const earlier = kept.length; // only these may match — never this report's own clones
	for (const d of duplicates) {
		const hits = [];
		for (let i = 0; i < earlier; i += 1)
			if (sameClone(kept[i], d)) hits.push(i);
		if (hits.length === 0) kept.push(d);
		else if (hits.length === 1 && isLarger(d, kept[hits[0]])) kept[hits[0]] = d;
	}
}

/**
 * Union of every report's `duplicates`, one entry per clone seen by more than one report.
 * @param {Array<{duplicates: object[]}>} reports parsed jscpd JSON reports
 * @returns {{duplicates: object[]}}
 */
export function mergeCpdReports(reports) {
	const kept = [];
	for (const r of reports) foldReport(kept, r.duplicates);
	return { duplicates: kept };
}

/** Parsed report, or a BROKEN cause — never a stand-in empty report. */
function readReport(path) {
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch (err) {
		return {
			broken:
				err.code === "ENOENT" ? "no such file" : `unreadable (${err.message})`,
		};
	}
	if (!Array.isArray(parsed?.duplicates))
		return { broken: "not a jscpd report (no duplicates array)" };
	return { report: parsed };
}

const toPosix = (p) => p.replaceAll("\\", "/");

/** One clone path made repo-relative from the root jscpd scanned (`rootRel`, itself
    repo-relative), or null when it leaves the repo. An absolute path is resolved first
    (links, 8.3 names), so it meets the real repository top. */
function repoRelative(name, rootRel, top) {
	const p = toPosix(name);
	const rel = isAbsolute(p)
		? toPosix(relative(top, realPath(p)))
		: fromScanRoot(posix.normalize(p), rootRel, top);
	return leavesRepo(rel) ? null : rel;
}

/** A relative clone path `p` read from the scan root: jscpd names files from the root
    it scanned, so `src/utils.ts` under `--root src` is `src/src/utils.ts` when that file
    is there. Only when it is not, and `p` already starts with the root, is `p` taken as
    repo-relative and kept as it is. */
function fromScanRoot(p, rootRel, top) {
	const joined = posix.join(rootRel, p);
	if (!isUnder(p, rootRel)) return joined;
	return existsSync(join(top, joined)) ? joined : p;
}

/** True when the repo-relative `p` is `root` or inside it ("." holds everything). */
const isUnder = (p, root) =>
	root === "." || p === root || p.startsWith(`${root}/`);

/** True when a path made relative to the repository top points outside it. */
const leavesRepo = (rel) =>
	rel === ".." || rel.startsWith("../") || isAbsolute(rel);

/**
 * Rewrites every clone path of one report from its scan root to repo-relative POSIX.
 * @param {object[]} duplicates one report's clones
 * @param {string} rootRel the scan root, repo-relative
 * @param {string} top the repository top folder
 * @returns {{duplicates: object[]} | {broken: string}}
 */
export function rerootClones(duplicates, rootRel, top) {
	const out = [];
	for (const d of duplicates) {
		const sides = {};
		for (const key of ["firstFile", "secondFile"]) {
			const name = d[key]?.name ?? "";
			const rel = repoRelative(name, rootRel, top);
			if (rel === null)
				return { broken: `clone path escapes the repo: ${name}` };
			sides[key] = { ...d[key], name: rel };
		}
		out.push({ ...d, ...sides });
	}
	return { duplicates: out };
}

/** The repository top of the cwd as `{ top }`, or `{ broken }`: never the cwd standing
    in for it. --no-optional-locks: a read never takes the index lock. */
const repoTop = () => {
	const r = spawnSync(
		"git",
		["--no-optional-locks", "rev-parse", "--show-toplevel"],
		{ encoding: "utf-8" },
	);
	const top = r.status === 0 ? r.stdout.trim() : "";
	return top
		? { top: realPath(top) }
		: { broken: `no repository top for --root (${gitFailure(r)})` };
};

/** The first line of why a git call failed. */
const gitFailure = (r) =>
	String(r.stderr || r.error?.message || "git failed")
		.trim()
		.split("\n")[0];

/** `[--root <dir>] <report>...` -> [{ path, root }]; a --root applies to every report
    after it until the next one. Null on a --root with no value. */
function parseArgs(args) {
	const runs = [];
	let root = "";
	for (let i = 0; i < args.length; i += 1) {
		if (args[i] !== "--root") runs.push({ path: args[i], root });
		else if (i + 1 < args.length) root = args[++i];
		else return null;
	}
	return runs;
}

/** The parsed report with its paths re-rooted when it has a --root; `at` is the
    repository top (`{ top }`) or why there is none (`{ broken }`). */
function loadReport({ path, root }, at) {
	const r = readReport(path);
	if (r.broken || !root) return r;
	if (at.broken) return at;
	const { top } = at;
	const rootRel = toPosix(relative(top, realPath(resolve(root)))) || ".";
	if (leavesRepo(rootRel))
		return { broken: `--root ${root} is outside the repo` };
	const rerooted = rerootClones(r.report.duplicates, rootRel, top);
	return rerooted.broken
		? rerooted
		: { report: { ...r.report, duplicates: rerooted.duplicates } };
}

function main(args) {
	const runs = parseArgs(args);
	if (!runs?.length) {
		process.stderr.write(
			"usage: jscpd-merge.mjs [--root <scan-root>] <report.json>...\n",
		);
		return 2;
	}
	const paths = runs.map((r) => r.path);
	const at = runs.some((r) => r.root) ? repoTop() : { top: "" };
	const reports = [];
	for (const run of runs) {
		const r = loadReport(run, at);
		if (r.broken) {
			process.stderr.write(`jscpd-merge: BROKEN ${run.path}: ${r.broken}\n`);
			return 2;
		}
		reports.push(r.report);
	}
	const merged = mergeCpdReports(reports);
	const passes = paths.map((report, i) => ({
		report,
		clones: reports[i].duplicates.length,
	}));
	process.stdout.write(`${JSON.stringify({ ...merged, passes }, null, 2)}\n`);
	return 0;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	process.exitCode = main(process.argv.slice(2));
}
