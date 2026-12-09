#!/usr/bin/env node

/**
 * warrant.mjs — deterministic Wave-2 warrant for the architectural-review steering checkpoint.
 *
 * Reads metrics.mjs (and optionally semantic.mjs) block output, applies each lens's
 * DEFECT PREDICATE — not raw row counts — and emits a per-lens live/dead vector plus a
 * three-band recommendation: skip | selective | full. This lets the checkpoint decide on
 * the FULL cross-cutting seed surface instead of only the Wave-1 structural findings, so a
 * structurally-clean-but-cross-cutting-dirty target can no longer read as "healthy".
 *
 * Calibrated against a real project, called the calibration project below (2026-07). Two
 * findings the raw numbers forced:
 *  - Raw block counts are dominated by UNFILTERED blocks: on its lib/, `export-usage`
 *    had 60 rows but 0 with inbound=0, and `write-sites` had 31 rows but 1 with writers>=2.
 *    So the warrant reads the inner field (inbound, writers), never the row count.
 *  - A (dead code) is knip-primary: knip found 4 dead exported types in lib/db that
 *    `export-usage inbound=0` missed entirely (db/types.ts is a scan-capped `inbound=?` hub).
 *
 * Documented regression case (the counterexample the band change exists for):
 *   the calibration project's `lib/generation/adaptive-context` (17 files) — G=0 Lc=0 D=0 (structurally SILENT,
 *   the old gate skipped it) yet a genuine feature-envy finding exists
 *   (applied-rules-trace -> rule-events, behavioralRefs=9). Its deterministic
 *   `feature-envy-candidates` seed (ratio=0.75, own=3) fires with NO semantic pass, so the
 *   warrant returns band=selective, liveLenses=[Fe] — the Fe lens runs and catches it.
 *
 * Usage:
 *   cat metrics.txt | node warrant.mjs --files=17 --knip-dead=0
 *   cat metrics.txt | node warrant.mjs --semantic=semantic.txt --knip-dead=4 --pre10
 *
 * Flags:
 *   --files=N              file count of the target (else read from metrics `file_count:` header)
 *   --target=PREFIX        target path prefix for --knip filtering (else metrics `target:` header)
 *   --knip=PATH            knip `--reporter json` output file (counts dead exports+types under target)
 *   --knip-dead=N          knip's dead export+type count (overrides --knip when given)
 *   --dup-families=PATH    dup-families.mjs output file (adds `dup-families` rows for Wave-1 D)
 *   --semantic=PATH        semantic.mjs output file (supersedes regex seeds for C/S/Fe where present)
 *   --owner-none=N         count of System-Model entities with `owner: NONE` (the S lens's second seed)
 *   --coverage-gaps=N      count of coverage-gap regions (T signal), optional
 *   --pre10                treat as a pre-1.0 review (forces the full band)
 *
 * Output (one JSON line): { fileCount, lenses, liveLenses, liveCount, unmeasured,
 *                           semantic, knip, knipDead, wave1Run, wave1Skip,
 *                           band, prompt, selectiveWave2, reason }
 */

import { readFileSync } from "node:fs";
import { parseInto } from "./bounded-output.mjs";

const WAVE1 = ["G", "Lc", "D"];
// The canonical Wave-2 lens set — the SINGLE source of truth (dogfooding C). Exactly one
// prompt per entry lives in references/wave2-lenses.md; SKILL.md's Wave-2 prose derives
// from this list. Sec/P existed in the reference and the dispatch table but were never
// emitted by the warrant; the in-file copies and the SKILL's 7/8/9/10-lens variants all
// collapse here.
const WAVE2 = ["C", "A", "T", "L", "Sec", "M", "S", "Fe", "Fp", "P"];
// No-cheap-seed lenses run whenever Wave 2 runs at all (the standing M/L rule; Sec joins
// it — security has no deterministic metric seed either, and SKILL Step 5d already
// declares it always-on).
const ALWAYS_ON = ["M", "L", "Sec"];
// The rest are seed-driven, measured from metrics/semantic/knip stdin. Derived, never
// hand-copied — the drift class this phase retires.
const CROSS_CUTTING = WAVE2.filter((l) => !ALWAYS_ON.includes(l)); // C A T S Fe Fp P

// --- flags ---------------------------------------------------------------
const flags = {};
for (const a of process.argv.slice(2)) {
	const m = a.match(/^--([^=]+)(?:=(.*))?$/);
	if (m) flags[m[1]] = m[2] ?? true;
}
const pre10 = flags.pre10 === true || flags.pre10 === "true";

function normalizePrefix(raw) {
	const posix = String(raw ?? "")
		.trim()
		.replaceAll("\\", "/");
	const stripped = posix.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
	return stripped === "" || stripped === "." ? "" : stripped;
}

function underTarget(filePath, targetPrefix) {
	if (!targetPrefix) return true;
	const norm = normalizePrefix(filePath);
	return norm === targetPrefix || norm.startsWith(`${targetPrefix}/`);
}

function resolveKnip(cliFlags, targetPrefix) {
	if (cliFlags["knip-dead"] != null) {
		return { knip: "ran", knipDead: Number(cliFlags["knip-dead"]) };
	}
	if (!cliFlags.knip) {
		return { knip: "not-run", knipDead: null };
	}
	let raw;
	try {
		raw = readFileSync(cliFlags.knip, "utf8");
	} catch (e) {
		process.stderr.write(
			`warrant: cannot read --knip file ${cliFlags.knip} (${e?.code ?? e?.message ?? e}): falling back to export-usage\n`,
		);
		return { knip: "unreadable", knipDead: null };
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch (e) {
		process.stderr.write(
			`warrant: invalid --knip JSON in ${cliFlags.knip} (${e?.message ?? e}): falling back to export-usage\n`,
		);
		return { knip: "invalid", knipDead: null };
	}
	if (
		!parsed ||
		typeof parsed !== "object" ||
		Array.isArray(parsed) ||
		!Array.isArray(parsed.issues)
	) {
		process.stderr.write(
			`warrant: invalid --knip JSON in ${cliFlags.knip} (expected object with issues array): falling back to export-usage\n`,
		);
		return { knip: "invalid", knipDead: null };
	}
	let count = 0;
	for (const issue of parsed.issues) {
		if (typeof issue?.file !== "string") continue;
		if (!underTarget(issue.file, targetPrefix)) continue;
		count +=
			(Array.isArray(issue.exports) ? issue.exports.length : 0) +
			(Array.isArray(issue.types) ? issue.types.length : 0);
	}
	return { knip: "ran", knipDead: count };
}

function readStdin() {
	try {
		return readFileSync(0, "utf8");
	} catch {
		return "";
	}
}

const blocks = {};
const headers = {};
let semanticReadable = false;
parseInto(readStdin(), blocks, headers);
if (flags["dup-families"]) {
	try {
		parseInto(readFileSync(flags["dup-families"], "utf8"), blocks, {});
	} catch (e) {
		process.stderr.write(
			`warrant: cannot read --dup-families file ${flags["dup-families"]} (${e?.code ?? e?.message ?? e}): proceeding on metrics blocks alone\n`,
		);
	}
}
if (flags.semantic) {
	// An unreadable --semantic file degrades to "semantic didn't run" (regex
	// fallbacks stay live) with a visible diagnostic — never an uncaught throw
	// from the one unguarded read in a family whose contract is always-exit-0.
	try {
		parseInto(readFileSync(flags.semantic, "utf8"), blocks, headers);
		semanticReadable = true;
	} catch (e) {
		process.stderr.write(
			`warrant: cannot read --semantic file ${flags.semantic} (${e?.code ?? e?.message ?? e}) — proceeding on the metrics blocks alone\n`,
		);
	}
}

const targetPrefix = normalizePrefix(
	flags.target != null ? flags.target : headers.target,
);
const { knip, knipDead } = resolveKnip(flags, targetPrefix);

const rows = (label) => blocks[label] ?? [];
const present = (label) => label in blocks; // header seen (even if the block is empty)
const toNum = (s, def = 0) => {
	const n = Number(s);
	return Number.isFinite(n) ? n : def;
};
const field = (row, re) => {
	const m = row.match(re);
	return m ? m[1] : null;
};

const fileCount =
	flags.files != null ? Number(flags.files) : toNum(headers.file_count, 0);
// semantic.mjs always emits its `-semantic` block headers, so their presence marks a run.
const semanticRan = present("type-fragmentation-semantic");

// How the semantic pass ended, surfaced in the output so a BROKEN run (status `broken:`)
// or a partial one (parse/tsconfig errors) is never read as "ran clean" or "absent":
//   not-run | unreadable | ran | ran-partial: <why> | unavailable: <why> | broken: <why> | no-output
const semanticOutcome = () => {
	if (!flags.semantic) return "not-run";
	if (!semanticReadable) return "unreadable";
	if (semanticRan) {
		const partial = [];
		if (toNum(String(headers.tsconfig_errors ?? "0").split(" ")[0]) > 0)
			partial.push(`tsconfig_errors=${headers.tsconfig_errors}`);
		if (toNum(field(String(headers.parse_errors ?? ""), /files=(\d+)/)) > 0)
			partial.push(`parse_errors ${headers.parse_errors}`);
		if (toNum(String(headers.targets_unmeasured ?? "0").split(" ")[0]) > 0)
			partial.push(`targets_unmeasured=${headers.targets_unmeasured}`);
		return partial.length ? `ran-partial: ${partial.join("; ")}` : "ran";
	}
	// Headers absent AND no status line: semantic.mjs crashed or its output was not
	// captured. That is a failed run, never "not run".
	return (
		rows("semantic-status")[0] ??
		"broken: semantic.mjs produced no output (crashed or not captured)"
	);
};
// A partial run (parse/tsconfig errors) still proves what it FOUND, but its empty
// blocks prove nothing: they must not supersede the regex seeds or read as clean.
const semanticPartial =
	semanticRan && semanticOutcome().startsWith("ran-partial");

// --- per-lens defect predicates (calibrated) -----------------------------
function feLive() {
	if (present("feature-envy-semantic")) {
		// confirmed genuine envy: a symbol doing behavioural work on the envied module
		const envy = rows("feature-envy-semantic").some(
			(r) => toNum(field(r, /behavioralRefs=(\d+)/)) >= 3,
		);
		if (envy || !semanticPartial) return envy;
	}
	// deterministic pre-signal: leans hard on one module (ratio>=0.7) AND has real own
	// surface (own>=2) — drops constants files (own=0) and thin forwarders.
	return rows("feature-envy-candidates").some((r) => {
		return (
			toNum(field(r, /ratio=([\d.]+)/)) >= 0.7 &&
			toNum(field(r, /own=(\d+)/)) >= 2
		);
	});
}

// write-sites source: semantic when it RESOLVED anything, else the regex block.
// Presence of the semantic HEADER is not enough (dogfooding #6): semantic.mjs always
// emits the header, so on a target whose table names it cannot resolve (unsupported
// db client, non-literal names) the empty block superseded the regex rows and the
// gate read "no persistence surface" while `write-sites` plainly showed table:/rpc:
// rows — S and P went dead on a target with a real db surface. An empty semantic
// block therefore falls back to the metric rows; a NON-empty one still supersedes.
const writeSiteRows = () => {
	if (rows("write-sites-semantic").length === 0) return rows("write-sites");
	// partial semantic: keep the regex rows too, so a file it could not resolve still counts
	return semanticPartial
		? [...rows("write-sites-semantic"), ...rows("write-sites")]
		: rows("write-sites-semantic");
};

function sLive() {
	// second seed: a System-Model entity with no owner is an ownership defect even at writers=1
	if (toNum(flags["owner-none"]) >= 1) return true;
	return writeSiteRows().some((r) => toNum(field(r, /writers=(\d+)/)) >= 2); // writers=1 is clean by design
}

function pLive() {
	// P is db-gated: it fires only when the target HAS persistence write-sites
	// (table:/rpc: rows, metric or semantic source) — no db surface, nothing to review.
	return writeSiteRows().some((r) => /^(table|rpc):/.test(r));
}

function aLive() {
	if (knipDead != null) return knipDead >= 1; // knip is authoritative for A when supplied
	if (present("dead-exports-semantic")) {
		if (rows("dead-exports-semantic").length >= 1) return true;
		// An EMPTY block is only proof of clean when the scan actually ran to completion:
		// a swallowed findReferences error (skipped_on_error>0), an examine-cap hit
		// (capped=true), or knip-delegation empties the block without meaning "no dead
		// exports" (L3-05/IX-5). Anything else falls through to the export-usage seed.
		const scan = headers.dead_export_scan ?? "";
		const complete =
			!semanticPartial &&
			scan.startsWith("examined=") &&
			!/\bcapped=true\b/.test(scan) &&
			toNum(field(scan, /skipped_on_error=(\d+)/), 0) === 0;
		if (complete) return false;
	}
	return rows("export-usage").some((r) => /\binbound=0\b/.test(r)); // exclude inbound=? (capped hubs)
}

function cLive() {
	if (!semanticRan) return null; // unmeasured without the semantic pass (deterministic C pre-signal is a follow-up)
	const found = rows("type-fragmentation-semantic").length >= 1;
	return found || !semanticPartial ? found : null; // a partial run's empty block is unmeasured, not clean
}

function dLive() {
	// literal copy-paste (via=lines/both) OR >=3 structural (Type-2) pairs — a lone
	// structural clone is too often coincidental to warrant the lens.
	const r = rows("dup-candidates");
	return r.some((x) => /via=(lines|both)/.test(x)) || r.length >= 3;
}

function tcLive() {
	// a co-change ripple group spanning >=3 files (>=2 commas in the files= list)
	return rows("co-change-groups").some(
		(r) => (r.match(/,/g) ?? []).length >= 2,
	);
}

function tLive() {
	return rows("test-density").length >= 1 || toNum(flags["coverage-gaps"]) >= 1;
}

function fpLive() {
	// failure propagation: >=2 files swallow failures, or one file does it habitually
	// (>=3 swallows). A lone empty catch is too often a justified best-effort
	// suppression to warrant a lens dispatch.
	const r = rows("catch-swallows");
	return r.length >= 2 || r.some((x) => toNum(field(x, /swallows=(\d+)/)) >= 3);
}

const lenses = {
	G: rows("godfile-candidates").length >= 1,
	Lc: rows("low-cohesion").length >= 1,
	D: dLive(),
	C: cLive(),
	A: aLive(),
	S: sLive(),
	Fe: feLive(),
	T: tLive(),
	Tc: tcLive(),
	Fp: fpLive(),
	P: pLive(),
};

const liveLenses = Object.entries(lenses)
	.filter(([, v]) => v === true)
	.map(([k]) => k);
const unmeasured = Object.entries(lenses)
	.filter(([, v]) => v === null)
	.map(([k]) => k);
const liveCount = liveLenses.length;

// --- three-band decision -------------------------------------------------
let band;
let reason;
if (fileCount >= 100 || pre10 || liveCount >= 4) {
	band = "full";
	reason = pre10
		? "pre-1.0 review — full sweep"
		: fileCount >= 100
			? `${fileCount} files ≥ 100 — full sweep`
			: `${liveCount} lenses warranted (≥4) — full sweep`;
} else if (liveCount >= 1) {
	band = "selective";
	reason = `${liveLenses.join(", ")} warranted on a ${fileCount}-file target — run them, skip the rest`;
} else {
	band = "skip";
	reason = `no cross-cutting seed on a ${fileCount}-file target — 10-dim health check only`;
}

// Wave-2 lens set to actually dispatch. Wave 1 (G/Lc/D) has already run by this point.
// selective = the live cross-cutting lenses + the always-on M/L/Sec. full = the WAVE2
// set with P kept db-gated (a no-persistence target gets no P agent even on full).
const selectiveWave2 =
	band === "skip"
		? []
		: band === "full"
			? WAVE2.filter((l) => l !== "P" || lenses.P === true)
			: [...liveLenses.filter((l) => CROSS_CUTTING.includes(l)), ...ALWAYS_ON];

const wave1Live = {
	G: rows("godfile-candidates").length >= 1,
	Lc: rows("low-cohesion").length >= 1,
	D: rows("dup-candidates").length >= 1 || rows("dup-families").length >= 1,
};
const wave1Run = WAVE1.filter((l) => wave1Live[l]);
const wave1Skip = WAVE1.filter((l) => !wave1Live[l]);

process.stdout.write(
	`${JSON.stringify({
		fileCount,
		lenses,
		liveLenses,
		liveCount,
		unmeasured,
		semantic: semanticOutcome(),
		knip,
		knipDead,
		wave1Run,
		wave1Skip,
		band,
		prompt: band === "full", // auto-run skip/selective; ask only before the expensive full sweep
		selectiveWave2,
		reason,
	})}\n`,
);
