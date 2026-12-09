// warrant.test.mjs — predicate + band tests for warrant.mjs, anchored to REAL
// numbers from the calibration project (2026-07). Proves the counterexample: a structurally-silent target
// with a genuine cross-cutting finding warrants a selective wave, not a skip.
// No dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { makeBoundedEmitter } from "../skills/architectural-review/_helpers/bounded-output.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const W = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"skills",
	"architectural-review",
	"_helpers",
	"warrant.mjs",
);
const tmp = mkdtempSync(join(tmpdir(), "warrant-"));

// Run warrant.mjs with `metrics` on stdin; opts.semantic written to a temp file.
function warrant(metrics, opts = {}) {
	const args = [];
	if (opts.files != null) args.push(`--files=${opts.files}`);
	if (opts.knipDead != null) args.push(`--knip-dead=${opts.knipDead}`);
	if (opts.target != null) args.push(`--target=${opts.target}`);
	if (opts.knip != null) {
		const p = join(tmp, `knip-${Math.random().toString(36).slice(2)}.json`);
		writeFileSync(
			p,
			typeof opts.knip === "string" ? opts.knip : JSON.stringify(opts.knip),
		);
		args.push(`--knip=${p}`);
	}
	if (opts.dupFamilies != null) {
		const p = join(tmp, `dupfam-${Math.random().toString(36).slice(2)}.txt`);
		writeFileSync(p, opts.dupFamilies);
		args.push(`--dup-families=${p}`);
	}
	if (opts.ownerNone != null) args.push(`--owner-none=${opts.ownerNone}`);
	if (opts.pre10) args.push("--pre10");
	if (opts.coverageGaps != null)
		args.push(`--coverage-gaps=${opts.coverageGaps}`);
	if (opts.semantic != null) {
		const p = join(tmp, `sem-${Math.random().toString(36).slice(2)}.txt`);
		writeFileSync(p, opts.semantic);
		args.push(`--semantic=${p}`);
	}
	const out = execFileSync("node", [W, ...args], {
		input: metrics,
		encoding: "utf-8",
	});
	return JSON.parse(out.trim());
}

// Tiny block builders — piped through the REAL emitter so a producer-side format
// change breaks these fixtures loudly (byte-identical to the old hand-rolled copy
// for every existing case, incl. zero-row `empties`: header only, no marker).
const block = (label, rows = []) => {
	const em = makeBoundedEmitter(
		Number.POSITIVE_INFINITY,
		Number.POSITIVE_INFINITY,
	);
	em.block(label, rows);
	return em.body();
};
const empties = (...labels) => labels.map((l) => block(l)).join("");

describe("warrant", () => {
	// ── Case 1: adaptive-context (17f) — THE counterexample ────────────────────
	// G=0 Lc=0 D=0 (structurally SILENT) but a real Fe seed. Old gate: SKIP. Warrant: selective[Fe].
	it(
		"Case 1: adaptive-context (17f) — structurally silent but a real Fe seed → selective[Fe]",
		() => {
			const metrics =
				"file_count: 17\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("feature-envy-candidates", [
					"lib/generation/adaptive-context/applied-rules-trace.ts\tenvies=@/lib/generation/rationale-snapshot\text=9\town=3\tratio=0.75",
					"lib/generation/adaptive-context/service.ts\tenvies=@/lib/generation/adaptive-context/history\text=9\town=4\tratio=0.69",
				]);
			const r = warrant(metrics, { knipDead: 0 });
			assert.equal(
				r.band,
				"selective",
				"adaptive-context → selective (not skip)",
			);
			assert.deepEqual(
				r.liveLenses,
				["Fe"],
				"only Fe warranted (ratio=0.75,own=3; service ratio=0.69 excluded)",
			);
			assert.deepEqual(
				r.selectiveWave2,
				["Fe", "M", "L", "Sec"],
				"selective runs Fe + always-on M/L/Sec",
			);
			assert.equal(r.prompt, false, "selective auto-runs, no prompt");
			assert.deepEqual(
				r.unmeasured,
				["C"],
				"C unmeasured without a semantic pass",
			);
		},
		TEST_TIMEOUT,
	);

	// ── Case 2: adaptive-application (9f) — Fe live, lone structural dup does NOT warrant D ──
	it(
		"Case 2: adaptive-application (9f) — Fe live, lone structural dup does NOT warrant D",
		() => {
			const metrics =
				"file_count: 9\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("dup-candidates", [
					"a.ts | b.ts\trun=0\tshared=6\toverlap=0.10\ttokenSim=0.82\tvia=structural",
				]) +
				block("feature-envy-candidates", [
					"lib/generation/adaptive-application/exact-transforms.ts\tenvies=./prescription-mutators\text=14\town=3\tratio=0.82",
				]);
			const r = warrant(metrics, { knipDead: 0 });
			assert.equal(r.band, "selective", "adaptive-application → selective");
			assert.equal(
				r.lenses.D,
				false,
				"a single via=structural pair does not warrant D",
			);
			assert.ok(r.liveLenses.includes("Fe"), "Fe warranted");
		},
		TEST_TIMEOUT,
	);

	// ── Case 3: lib/domain (22f) — genuinely clean cross-cutting (semantic confirms C=0) ──
	it(
		"Case 3: lib/domain (22f) — genuinely clean cross-cutting (semantic confirms C=0)",
		() => {
			const metrics =
				"file_count: 22\n" +
				empties(
					"godfile-candidates",
					"feature-envy-candidates",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("low-cohesion", [
					"lib/domain/string-normalization.ts\tcoh=0.33\tsyms=7\tislands=5",
				]) +
				block("dup-candidates", [
					"a.ts | b.ts\trun=8\tshared=8\toverlap=0.3\ttokenSim=0.4\tvia=lines",
				]);
			const semantic =
				"files_in_target: 22\n" +
				block("write-sites-semantic") +
				block("feature-envy-semantic") +
				block("dead-exports-semantic") +
				block("type-fragmentation-semantic");
			const r = warrant(metrics, { files: 22, knipDead: 0, semantic });
			assert.equal(
				r.band,
				"selective",
				"lib/domain → selective (Lc+D), not full",
			);
			assert.deepEqual(
				r.liveLenses.sort(),
				["D", "Lc"],
				"only Lc + literal-D warranted",
			);
			assert.deepEqual(
				r.unmeasured,
				[],
				"C measured (semantic ran) and clean → not unmeasured",
			);
			assert.equal(
				r.lenses.C,
				false,
				"0 type-fragmentation over the examined types",
			);
		},
		TEST_TIMEOUT,
	);

	// ── Case 4: lib (258f) — big + multi-axis dirty → full, prompt ─────────────
	it(
		"Case 4: lib (258f) — big + multi-axis dirty → full, prompt",
		() => {
			const feRows = Array.from(
				{ length: 5 },
				(_, i) => `f${i}.ts\tenvies=@/m\text=10\town=3\tratio=0.85`,
			);
			const dupRows = Array.from(
				{ length: 13 },
				(_, i) =>
					`a${i}.ts | b${i}.ts\trun=0\tshared=5\toverlap=0.1\ttokenSim=0.9\tvia=structural`,
			);
			const metrics =
				"file_count: 258\n" +
				empties("export-usage", "co-change-groups", "test-density") +
				block("godfile-candidates", [
					"lib/db/weekly-plans.ts\t589\t6.1x\tcats=1\tcoh=0.38\tsize+low-cohesion",
				]) +
				block("low-cohesion", [
					"a.ts\tcoh=0.2\tsyms=10\tislands=8",
					"b.ts\tcoh=0.3\tsyms=9\tislands=6",
					"c.ts\tcoh=0.3\tsyms=7\tislands=5",
					"d.ts\tcoh=0.33\tsyms=7\tislands=5",
				]) +
				block("dup-candidates", dupRows) +
				block("feature-envy-candidates", feRows) +
				block("write-sites", ["table:x\twriters=2\tfiles=a.ts, b.ts"]);
			const r = warrant(metrics, { knipDead: 0 });
			assert.equal(r.band, "full", "lib → full (258 files ≥ 100)");
			assert.equal(r.prompt, true, "full sweep prompts the developer");
			assert.deepEqual(
				r.selectiveWave2,
				["C", "A", "T", "L", "Sec", "M", "S", "Fe", "Fp", "P"],
				"full runs all ten (P live: db rows)",
			);
			assert.ok(r.liveCount >= 4, "multiple lenses live");
		},
		TEST_TIMEOUT,
	);

	// ── Case 5: lib/db (36f) — structurally moderate + real C drift + knip A → full ──
	// Also proves: semantic write-sites (all writers=1) SUPERSEDES the metric's writers=2 false positive.
	it(
		"Case 5: lib/db (36f) — structurally moderate + real C drift + knip A → full",
		() => {
			const metrics =
				"file_count: 36\n" +
				empties(
					"godfile-candidates",
					"feature-envy-candidates",
					"export-usage",
					"co-change-groups",
					"test-density",
				) +
				block("low-cohesion", [
					"a.ts\tcoh=0.3\tsyms=7\tislands=5",
					"b.ts\tcoh=0.35\tsyms=6\tislands=4",
				]) +
				block("dup-candidates", [
					"a.ts | b.ts\tvia=lines",
					"c.ts | d.ts\tvia=lines",
					"e.ts | f.ts\tvia=structural",
				]) +
				block("write-sites", [
					"table:weekly_plans\twriters=2\tfiles=a.ts, b.ts",
				]); // metric says 2...
			const semantic =
				"files_in_target: 36\n" +
				block("write-sites-semantic", [
					"table:weekly_plans\twriters=1\tfiles=lib/db/weekly-plans.ts",
				]) + // ...semantic corrects to 1
				block("feature-envy-semantic", [
					"lib/db/athlete-profile-mappers.ts\tenvies=lib/domain/intake-contract.ts\text=29\town=4\tratio=0.88\tbehavioralRefs=6\tdataRefs=23",
				]) +
				block("dead-exports-semantic") +
				block("type-fragmentation-semantic", [
					"kind=drift\tname=ExerciseSourceBindingRow\tdefs=2\tfiles=lib/db/exercises/presentation.ts:21, lib/db/provider-exercise-catalog/types.ts:51",
				]);
			const r = warrant(metrics, { files: 36, knipDead: 4, semantic });
			assert.equal(
				r.lenses.S,
				false,
				"semantic write-sites (writers=1) supersedes metric writers=2 → S clean",
			);
			assert.equal(r.lenses.C, true, "type-fragmentation drift → C live");
			assert.equal(
				r.lenses.A,
				true,
				"knip found 4 dead → A live (export-usage was blind to them)",
			);
			assert.equal(r.band, "full", "lib/db → full (≥4 lenses: Lc,D,C,A,Fe)");
		},
		TEST_TIMEOUT,
	);

	// ── Predicate units ────────────────────────────────────────────────────────
	// A: export-usage inbound=0 counts, inbound=? (capped hub) does NOT.
	it(
		"A: export-usage inbound=0 counts, inbound=? (capped hub) does NOT",
		() => {
			const m =
				"file_count: 10\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("export-usage", [
					"hub.ts\texports=68\tinbound=?",
					"dead.ts\texports=4\tinbound=0",
				]);
			const r = warrant(m); // no --knip-dead → fall through to export-usage
			assert.equal(r.lenses.A, true, "inbound=0 makes A live");
		},
		TEST_TIMEOUT,
	);

	it(
		"A: inbound=? (capped hub) is not dead → A stays clean, band skip",
		() => {
			const m =
				"file_count: 10\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("export-usage", ["hub.ts\texports=68\tinbound=?"]);
			const r = warrant(m);
			assert.equal(
				r.lenses.A,
				false,
				"inbound=? (capped) is NOT dead → A stays clean",
			);
			assert.equal(r.band, "skip", "no live seed at all → skip");
		},
		TEST_TIMEOUT,
	);

	// Fe: constants file (own=0, ratio=1.0) is rejected.
	it(
		"Fe: constants file (own=0, ratio=1.0) is rejected",
		() => {
			const m =
				"file_count: 10\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("feature-envy-candidates", [
					"constants.ts\tenvies=@/m\text=5\town=0\tratio=1.00",
				]);
			const r = warrant(m, { knipDead: 0 });
			assert.equal(
				r.lenses.Fe,
				false,
				"own=0 constants file is not feature envy",
			);
			assert.equal(r.band, "skip");
		},
		TEST_TIMEOUT,
	);

	// Fp: a lone swallow does not warrant; two swallowing files (or one habitual) do.
	it(
		"Fp: a lone swallow does not warrant; two swallowing files (or one habitual) do",
		() => {
			const empt = empties(
				"godfile-candidates",
				"low-cohesion",
				"dup-candidates",
				"feature-envy-candidates",
				"export-usage",
				"write-sites",
				"co-change-groups",
				"test-density",
			);
			const lone =
				"file_count: 12\n" +
				empt +
				block("catch-swallows", ["src/sync.ts\tswallows=1"]);
			const r1 = warrant(lone, { knipDead: 0 });
			assert.equal(
				r1.lenses.Fp,
				false,
				"one file, one swallow → Fp stays clean (justified best-effort)",
			);
			assert.equal(r1.band, "skip");

			const spread =
				"file_count: 12\n" +
				empt +
				block("catch-swallows", [
					"src/sync.ts\tswallows=1",
					"src/push.ts\tswallows=1",
				]);
			const r2 = warrant(spread, { knipDead: 0 });
			assert.equal(r2.lenses.Fp, true, ">=2 swallowing files → Fp live");
			assert.equal(r2.band, "selective");
			assert.deepEqual(
				r2.selectiveWave2,
				["Fp", "M", "L", "Sec"],
				"selective dispatches Fp + always-on M/L/Sec",
			);

			const habitual =
				"file_count: 12\n" +
				empt +
				block("catch-swallows", ["src/sync.ts\tswallows=3"]);
			assert.equal(
				warrant(habitual, { knipDead: 0 }).lenses.Fp,
				true,
				"one habitual file (>=3) → Fp live",
			);
		},
		TEST_TIMEOUT,
	);

	// S: second seed — a System-Model owner:NONE entity warrants S even with writers<2.
	it(
		"S: second seed — a System-Model owner:NONE entity warrants S even with writers<2",
		() => {
			const m =
				"file_count: 15\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"export-usage",
					"co-change-groups",
					"test-density",
				) +
				block("write-sites", ["table:x\twriters=1\tfiles=a.ts"]);
			assert.equal(
				warrant(m, { knipDead: 0 }).lenses.S,
				false,
				"writers=1 alone → S clean",
			);
			const r = warrant(m, { knipDead: 0, ownerNone: 2 });
			assert.equal(
				r.lenses.S,
				true,
				"owner:NONE entity → S warranted even at writers=1",
			);
			assert.equal(r.band, "selective");
			assert.ok(
				r.selectiveWave2.includes("S"),
				"S dispatched in selective when its owner seed fires",
			);
			assert.ok(
				r.selectiveWave2.includes("P"),
				"write-sites table row -> P rides selective too",
			);
		},
		TEST_TIMEOUT,
	);

	// ── P: db-gated (dogfooding C) ─────────────────────────────────────────────
	it(
		"P: db-gated (dogfooding C)",
		() => {
			const empt = empties(
				"godfile-candidates",
				"low-cohesion",
				"dup-candidates",
				"feature-envy-candidates",
				"export-usage",
				"write-sites",
				"co-change-groups",
				"test-density",
			);
			// pre-1.0 + all-empty blocks (incl. empty write-sites): full band WITHOUT P.
			const noDb = warrant(`file_count: 12\n${empt}`, {
				knipDead: 0,
				pre10: true,
			});
			assert.deepEqual(
				noDb.selectiveWave2,
				["C", "A", "T", "L", "Sec", "M", "S", "Fe", "Fp"],
				"full without db rows excludes P",
			);
			assert.equal(noDb.lenses.P, false, "no write-sites rows -> P dead");

			// a single rpc row makes P live and dispatches it.
			const rpcMetrics =
				"file_count: 12\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"export-usage",
					"co-change-groups",
					"test-density",
				) +
				block("write-sites", ["rpc:sync\twriters=1"]);
			const rpc = warrant(rpcMetrics, { knipDead: 0 });
			assert.equal(rpc.lenses.P, true, "rpc row -> P live");
			assert.ok(
				rpc.liveLenses.includes("P") &&
					rpc.band === "selective" &&
					rpc.selectiveWave2.includes("P"),
				"P warranted, dispatched on selective",
			);

			// an EMPTY semantic write-sites does NOT supersede a metric row (dogfooding #6):
			// semantic.mjs always emits the header, so a target whose table names it cannot
			// resolve would read "no db surface" while the regex plainly saw table:/rpc: rows.
			// Empty semantic block -> fall back to the metric rows; P stays live.
			const metricRow =
				"file_count: 12\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"export-usage",
					"co-change-groups",
					"test-density",
				) +
				block("write-sites", ["table:x\twriters=1"]);
			const emptySem = warrant(metricRow, {
				knipDead: 0,
				semantic: `files_in_target: 12\n${block("write-sites-semantic")}${block("feature-envy-semantic")}${block("dead-exports-semantic")}${block("type-fragmentation-semantic")}`,
			});
			assert.equal(
				emptySem.lenses.P,
				true,
				"empty semantic block falls back to metric rows -> P live",
			);

			// a NON-empty semantic write-sites still supersedes: its resolved rows are the
			// signal, the metric rows drop to corroboration (S reads writers from semantic).
			const resolvedSem = warrant(
				"file_count: 12\n" +
					empties(
						"godfile-candidates",
						"low-cohesion",
						"dup-candidates",
						"feature-envy-candidates",
						"export-usage",
						"co-change-groups",
						"test-density",
					) +
					block("write-sites", ["table:x\twriters=2\tfiles=a.ts, b.ts"]),
				{
					knipDead: 0,
					semantic: `files_in_target: 12\n${block("write-sites-semantic", ["table:x\twriters=1\tfiles=a.ts"])}${block("feature-envy-semantic")}${block("dead-exports-semantic")}${block("type-fragmentation-semantic")}`,
				},
			);
			assert.equal(
				resolvedSem.lenses.P,
				true,
				"resolved semantic db rows -> P live",
			);
			assert.equal(
				resolvedSem.lenses.S,
				false,
				"non-empty semantic still supersedes S: writers=1 resolved beats the regex writers=2",
			);

			// and the S fallback mirrors P: metric writers=2 with an EMPTY semantic block stays live.
			const sFallback = warrant(
				"file_count: 12\n" +
					empties(
						"godfile-candidates",
						"low-cohesion",
						"dup-candidates",
						"feature-envy-candidates",
						"export-usage",
						"co-change-groups",
						"test-density",
					) +
					block("write-sites", ["table:x\twriters=2\tfiles=a.ts, b.ts"]),
				{
					knipDead: 0,
					semantic: `files_in_target: 12\n${block("write-sites-semantic")}${block("feature-envy-semantic")}${block("dead-exports-semantic")}${block("type-fragmentation-semantic")}`,
				},
			);
			assert.equal(
				sFallback.lenses.S,
				true,
				"empty semantic block falls back to metric rows -> S live at writers=2",
			);
		},
		TEST_TIMEOUT,
	);

	// ── Sec: only-absent-on-skip pin (the sole state without Sec) ──────────────
	it(
		"Sec: only-absent-on-skip pin (the sole state without Sec)",
		() => {
			const empt = empties(
				"godfile-candidates",
				"low-cohesion",
				"dup-candidates",
				"feature-envy-candidates",
				"export-usage",
				"write-sites",
				"co-change-groups",
				"test-density",
			);
			const r = warrant(`file_count: 12\n${empt}`, { knipDead: 0 });
			assert.equal(r.band, "skip");
			assert.deepEqual(
				r.selectiveWave2,
				[],
				"skip band dispatches nothing — the only Sec-absent state",
			);
		},
		TEST_TIMEOUT,
	);

	// Band boundaries.
	it(
		"Band boundaries",
		() => {
			// liveCount == 4 forces full even below 100 files.
			const m =
				"file_count: 20\n" +
				empties(
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("godfile-candidates", [
					"g.ts\t500\t5x\tcats=3\tcoh=0.3\tmixing",
				]) +
				block("low-cohesion", ["l.ts\tcoh=0.2\tsyms=8\tislands=6"]) +
				block("dup-candidates", ["a|b\tvia=lines"]) +
				block("feature-envy-candidates", [
					"e.ts\tenvies=@/m\text=10\town=3\tratio=0.8",
				]);
			const r = warrant(m, { knipDead: 0 });
			assert.equal(r.liveCount, 4, "G,Lc,D,Fe live");
			assert.equal(
				r.band,
				"full",
				"≥4 warranted lenses → full even on a small target",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pre-1.0 forces full even when nothing is live",
		() => {
			// pre-1.0 forces full even when nothing is live.
			const m =
				"file_count: 12\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				);
			const r = warrant(m, { knipDead: 0, pre10: true });
			assert.equal(r.band, "full", "pre-1.0 → full sweep regardless of seed");
		},
		TEST_TIMEOUT,
	);

	// ── A-lens: block-presence is NOT scan-completeness (M2 — broken != absent) ──
	// An EMPTY dead-exports-semantic block only proves clean when the scan ran to
	// completion: dropped candidates (skipped_on_error>0), a cap hit (capped=true), or
	// knip-delegation-without-knip-flag must all fall through to the export-usage seed.
	it(
		"A-lens: block-presence is not scan-completeness (broken != absent)",
		() => {
			const mkMetrics = () =>
				"file_count: 10\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("export-usage", ["dead.ts\texports=4\tinbound=0"]);
			const mkSemantic = (scan) =>
				`files_in_target: 10\ndead_export_scan: ${scan}\n` +
				block("write-sites-semantic") +
				block("feature-envy-semantic") +
				block("dead-exports-semantic") +
				block("type-fragmentation-semantic");

			const dropped = warrant(mkMetrics(), {
				semantic: mkSemantic("examined=5 capped=false skipped_on_error=2"),
			});
			assert.equal(
				dropped.lenses.A,
				true,
				"dropped candidates (skipped_on_error=2) → empty block untrusted, export-usage fallback fires",
			);

			const complete = warrant(mkMetrics(), {
				semantic: mkSemantic("examined=5 capped=false skipped_on_error=0"),
			});
			assert.equal(
				complete.lenses.A,
				false,
				"complete empty block (skipped_on_error=0, uncapped) is trusted → A clean",
			);

			const cappedScan = warrant(mkMetrics(), {
				semantic: mkSemantic("examined=1200 capped=true skipped_on_error=0"),
			});
			assert.equal(
				cappedScan.lenses.A,
				true,
				"capped scan → empty block untrusted, fallback fires",
			);

			const delegated = warrant(mkMetrics(), {
				semantic: mkSemantic("skipped (knip present — A delegated to knip)"),
			});
			assert.equal(
				delegated.lenses.A,
				true,
				"delegated-but-no-knip-flag → falls through to export-usage",
			);
		},
		TEST_TIMEOUT,
	);

	// ── Contract: truncation marker rows flow through the parser without tripping predicates ──
	it(
		"Contract: truncation marker rows flow through the parser without tripping predicates",
		() => {
			const em = makeBoundedEmitter(1, Number.POSITIVE_INFINITY);
			em.block("feature-envy-candidates", [
				"a.ts\tenvies=@/m\text=9\town=3\tratio=0.75",
				"b.ts\tenvies=@/m\text=9\town=3\tratio=0.75",
			]);
			const m = `file_count: 17\n${empties("godfile-candidates", "low-cohesion", "dup-candidates", "export-usage", "write-sites", "co-change-groups", "test-density")}${em.body()}`;
			const r = warrant(m, { knipDead: 0 });
			assert.equal(
				r.band,
				"selective",
				"truncated block still parses; surviving row warrants Fe",
			);
			assert.deepEqual(
				r.liveLenses,
				["Fe"],
				"marker line has no fields → ignored by predicates",
			);
		},
		TEST_TIMEOUT,
	);

	// ── Contract: unreadable --semantic file degrades (exit 0 + stderr diagnostic), never throws ──
	it(
		"Contract: unreadable --semantic file degrades (exit 0 + stderr diagnostic), never throws",
		() => {
			const r = spawnSync(
				"node",
				[W, "--files=17", `--semantic=${join(tmp, "does-not-exist.txt")}`],
				{
					input: `file_count: 17\n${empties("godfile-candidates", "low-cohesion", "dup-candidates", "export-usage", "write-sites", "co-change-groups", "test-density", "feature-envy-candidates")}`,
					encoding: "utf-8",
				},
			);
			assert.equal(
				r.status,
				0,
				`unreadable --semantic must not crash (stderr: ${r.stderr})`,
			);
			assert.match(
				r.stderr,
				/cannot read --semantic file/,
				"diagnostic names the degrade",
			);
			const j = JSON.parse(r.stdout.trim());
			assert.equal(
				typeof j.band,
				"string",
				"still emits the JSON verdict on the regex path",
			);
		},
		TEST_TIMEOUT,
	);

	// -- Speedup 3: --knip JSON parsing + target filtering + fail-closed fallback --
	it(
		"Speedup 3: --knip filters issues by target, counts exports + types, and drives A",
		() => {
			const baseMetrics = (targetLine) =>
				`${targetLine}file_count: 15\n` +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"export-usage",
					"write-sites",
					"co-change-groups",
					"test-density",
				);
			const knipJson = {
				files: ["unused.ts"],
				issues: [
					{
						file: "lib/db/types.ts",
						exports: [{ name: "Foo" }],
						types: [{ name: "Bar" }, { name: "Baz" }],
					},
					{
						file: "lib/db-extra/other.ts",
						exports: [{ name: "Leak" }],
						types: [],
					},
					{
						file: "lib/ui/button.ts",
						exports: [{ name: "Btn" }],
						types: [{ name: "BtnProps" }],
					},
				],
			};

			// Filters using headers.target from metrics stdin; lib/db-extra must NOT match lib/db
			const rDb = warrant(baseMetrics("target: lib/db\n"), { knip: knipJson });
			assert.equal(rDb.knip, "ran");
			assert.equal(rDb.knipDead, 3);
			assert.equal(rDb.lenses.A, true);

			// Explicit --target overrides headers.target; matching target with 0 dead -> A false
			const rClean = warrant(baseMetrics("target: lib/db\n"), {
				target: "lib/clean/",
				knip: knipJson,
			});
			assert.equal(rClean.knip, "ran");
			assert.equal(rClean.knipDead, 0);
			assert.equal(rClean.lenses.A, false);
			assert.equal(rClean.band, "skip");

			// Target "." (or absent target) counts all issues
			const rAll = warrant(baseMetrics("target: .\n"), { knip: knipJson });
			assert.equal(rAll.knip, "ran");
			assert.equal(rAll.knipDead, 6);
			assert.equal(rAll.lenses.A, true);

			// Back-compat: --knip-dead takes precedence over --knip
			const rOverride = warrant(baseMetrics("target: lib/db\n"), {
				knip: knipJson,
				knipDead: 0,
			});
			assert.equal(rOverride.knip, "ran");
			assert.equal(rOverride.knipDead, 0);
			assert.equal(rOverride.lenses.A, false);

			// Neither --knip nor --knip-dead -> knip: "not-run", knipDead: null
			const rNotRun = warrant(baseMetrics("target: lib/db\n"));
			assert.equal(rNotRun.knip, "not-run");
			assert.equal(rNotRun.knipDead, null);
		},
		TEST_TIMEOUT,
	);

	it(
		"Speedup 3: unreadable or invalid --knip fails closed (stderr + fallback to export-usage, never 0)",
		() => {
			const metricsWithDeadExport =
				"target: lib/db\nfile_count: 10\n" +
				empties(
					"godfile-candidates",
					"low-cohesion",
					"dup-candidates",
					"feature-envy-candidates",
					"write-sites",
					"co-change-groups",
					"test-density",
				) +
				block("export-usage", ["lib/db/old.ts\texports=3\tinbound=0"]);

			// Missing file -> knip: "unreadable", knipDead: null, falls back to export-usage (A true)
			const rMissing = spawnSync(
				"node",
				[W, `--knip=${join(tmp, "no-such-knip.json")}`],
				{ input: metricsWithDeadExport, encoding: "utf-8" },
			);
			assert.equal(rMissing.status, 0);
			assert.match(rMissing.stderr, /cannot read --knip file/);
			const jMissing = JSON.parse(rMissing.stdout.trim());
			assert.equal(jMissing.knip, "unreadable");
			assert.equal(jMissing.knipDead, null);
			assert.equal(jMissing.lenses.A, true);

			// Malformed JSON -> knip: "invalid", knipDead: null, falls back to export-usage (A true)
			const badJsonPath = join(tmp, "bad-knip.json");
			writeFileSync(badJsonPath, "{ not json");
			const rBad = spawnSync("node", [W, `--knip=${badJsonPath}`], {
				input: metricsWithDeadExport,
				encoding: "utf-8",
			});
			assert.equal(rBad.status, 0);
			assert.match(rBad.stderr, /invalid --knip JSON/);
			const jBad = JSON.parse(rBad.stdout.trim());
			assert.equal(jBad.knip, "invalid");
			assert.equal(jBad.knipDead, null);
			assert.equal(jBad.lenses.A, true);

			// Wrong JSON shape (missing issues array) -> knip: "invalid", knipDead: null
			const wrongShapePath = join(tmp, "wrong-shape-knip.json");
			writeFileSync(wrongShapePath, JSON.stringify({ error: "TOOL_FAILED" }));
			const rShape = spawnSync("node", [W, `--knip=${wrongShapePath}`], {
				input: metricsWithDeadExport,
				encoding: "utf-8",
			});
			assert.equal(rShape.status, 0);
			assert.match(rShape.stderr, /invalid --knip JSON/);
			const jShape = JSON.parse(rShape.stdout.trim());
			assert.equal(jShape.knip, "invalid");
			assert.equal(jShape.knipDead, null);
			assert.equal(jShape.lenses.A, true);
		},
		TEST_TIMEOUT,
	);

	it(
		"Speedup 3: auto file_count triggers full at >= 100 without --files, and --files overrides",
		() => {
			const empt = empties(
				"godfile-candidates",
				"low-cohesion",
				"dup-candidates",
				"feature-envy-candidates",
				"export-usage",
				"write-sites",
				"co-change-groups",
				"test-density",
			);
			const rAuto = warrant(`file_count:   100\n${empt}`, { knipDead: 0 });
			assert.equal(rAuto.fileCount, 100);
			assert.equal(rAuto.band, "full");
			assert.equal(rAuto.prompt, true);

			const rOverride = warrant(`file_count:   100\n${empt}`, {
				files: 20,
				knipDead: 0,
			});
			assert.equal(rOverride.fileCount, 20);
			assert.equal(rOverride.band, "skip");
		},
		TEST_TIMEOUT,
	);

	it(
		"Speedup 3: wave1Run and wave1Skip partition [G, Lc, D] across all combinations including --dup-families",
		() => {
			const otherEmpties = empties(
				"feature-envy-candidates",
				"export-usage",
				"write-sites",
				"co-change-groups",
				"test-density",
			);
			const gRow = "g.ts\t500\t5x\tcats=2\tcoh=0.3\tsize";
			const lcRow = "l.ts\tcoh=0.2\tsyms=8\tislands=6";
			const dRow =
				"a.ts | b.ts\trun=0\tshared=5\toverlap=0.1\ttokenSim=0.8\tvia=structural";
			const famBlock = block("dup-families", [
				"F1\tspread=3\tlines=18\tfiles=a.ts,b.ts,c.ts",
			]);

			for (const hasG of [false, true]) {
				for (const hasLc of [false, true]) {
					for (const dMode of [
						"none",
						"candidates",
						"families-inline",
						"families-flag",
					]) {
						const metrics =
							"file_count: 15\n" +
							otherEmpties +
							block("godfile-candidates", hasG ? [gRow] : []) +
							block("low-cohesion", hasLc ? [lcRow] : []) +
							block("dup-candidates", dMode === "candidates" ? [dRow] : []) +
							(dMode === "families-inline" ? famBlock : "");
						const opts = {
							knipDead: 0,
							...(dMode === "families-flag" ? { dupFamilies: famBlock } : {}),
						};
						const r = warrant(metrics, opts);
						const hasD = dMode !== "none";
						const wantRun = [
							...(hasG ? ["G"] : []),
							...(hasLc ? ["Lc"] : []),
							...(hasD ? ["D"] : []),
						];
						const wantSkip = ["G", "Lc", "D"].filter(
							(l) => !wantRun.includes(l),
						);
						assert.deepEqual(r.wave1Run, wantRun);
						assert.deepEqual(r.wave1Skip, wantSkip);
					}
				}
			}

			// Unreadable --dup-families degrades with stderr diagnostic and exit 0
			const rBadFam = spawnSync(
				"node",
				[W, `--dup-families=${join(tmp, "missing-fam.txt")}`],
				{
					input: `file_count: 10\n${otherEmpties}${empties("godfile-candidates", "low-cohesion", "dup-candidates")}`,
					encoding: "utf-8",
				},
			);
			assert.equal(rBadFam.status, 0);
			assert.match(rBadFam.stderr, /cannot read --dup-families file/);
			const jBadFam = JSON.parse(rBadFam.stdout.trim());
			assert.deepEqual(jBadFam.wave1Run, []);
			assert.deepEqual(jBadFam.wave1Skip, ["G", "Lc", "D"]);
		},
		TEST_TIMEOUT,
	);
});
