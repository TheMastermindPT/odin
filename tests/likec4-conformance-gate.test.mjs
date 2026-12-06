// likec4-conformance-gate.test.mjs — tests for the Level-3 conformance gate.
//
//   npx vitest run tests/likec4-conformance-gate.test.mjs
//
// Builds model + graph fixtures that drive the wrapped likec4-conformance.mjs to specific
// undocumented/aspirational/status outputs, then asserts the gate's exit code + listing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HERE = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"skills",
	"architectural-review",
	"_helpers",
);
const GATE = join(HERE, "likec4-conformance-gate.mjs");
const tmp = mkdtempSync(join(tmpdir(), "c4gate-"));

const writeJson = (name, obj) => {
	const p = join(tmp, name);
	writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
	return p;
};
const runGate = (argv) =>
	spawnSync("node", [GATE, ...argv], { encoding: "utf-8" });

// A covered model: svc(dir a) -> db(dir b) declared; the code edge a/x.ts -> b/y.ts is covered.
const modelCovered = writeJson("m-covered.json", {
	elements: {
		svc: { kind: "container", title: "svc", metadata: { dir: "a" } },
		db: { kind: "container", title: "db", metadata: { dir: "b" } },
	},
	relations: { r1: { source: "svc", target: "db", title: "reads" } },
});
const graphCovered = writeJson("g-covered.json", { "a/x.ts": ["b/y.ts"] });
// Undocumented: three mapped elements, NO declared rels; two cross-element code edges.
const modelUndoc = writeJson("m-undoc.json", {
	elements: {
		svc: { metadata: { dir: "a" } },
		db: { metadata: { dir: "b" } },
		api: { metadata: { dir: "c" } },
	},
	relations: {},
});
const graphUndoc = writeJson("g-undoc.json", {
	"a/x.ts": ["b/y.ts", "c/z.ts"],
});
// Aspirational: svc -> db declared but the only code edge is intra-svc (no covering edge).
const modelAsp = writeJson("m-asp.json", {
	elements: { svc: { metadata: { dir: "a" } }, db: { metadata: { dir: "b" } } },
	relations: { r1: { source: "svc", target: "db", title: "reads" } },
});
const graphAsp = writeJson("g-asp.json", { "a/x.ts": ["a/y.ts"] });

describe("likec4-conformance-gate", () => {
	// 1. gate exits 0 when undocumented <= threshold ("OK").
	it(
		"gate passes under threshold",
		() => {
			const ok = runGate([
				"--model",
				modelCovered,
				"--graph",
				graphCovered,
				"--max-undocumented",
				"0",
			]);
			assert.equal(
				ok.status,
				0,
				`pass under threshold exits 0 (stderr: ${ok.stderr})`,
			);
			assert.match(ok.stderr, /likec4-conformance-gate: OK/, "OK message");
			assert.match(ok.stderr, /undocumented 0 <= 0/, "reports the count");
		},
		TEST_TIMEOUT,
	);

	// 2. gate exits 1 when undocumented > threshold, listing the offending edges.
	it(
		"gate fails over threshold, passes at the raised threshold",
		() => {
			const fail = runGate([
				"--model",
				modelUndoc,
				"--graph",
				graphUndoc,
				"--max-undocumented",
				"0",
			]);
			assert.equal(fail.status, 1, "over threshold exits 1");
			assert.match(fail.stderr, /^FAIL/m, "starts with FAIL");
			assert.match(
				fail.stderr,
				/2 undocumented edge\(s\) \(max 0\)/,
				"names the count",
			);
			assert.match(
				fail.stderr,
				/\n {2}\S+ -> \S+/,
				"lists an offending edge indented",
			);
			assert.equal(
				runGate([
					"--model",
					modelUndoc,
					"--graph",
					graphUndoc,
					"--max-undocumented",
					"2",
				]).status,
				0,
				"same fixture at --max-undocumented 2 exits 0",
			);
		},
		TEST_TIMEOUT,
	);

	// 3. gate degrades to exit 0 (SKIP) when conformance can't compute.
	it(
		"gate skips on degraded conformance",
		() => {
			const bogus = writeJson("m-bogus.json", "not json");
			const deg = runGate(["--model", bogus, "--graph", graphCovered]);
			assert.equal(deg.status, 0, "degraded exits 0 (SKIP, never a failure)");
			assert.match(deg.stderr, /SKIP/, "SKIP message");
			assert.match(deg.stderr, /degraded/, "names degraded");
		},
		TEST_TIMEOUT,
	);

	// 4. optional aspirational threshold — the FAIL listing shows the aspirational block.
	it(
		"gate aspirational threshold",
		() => {
			assert.equal(
				runGate([
					"--model",
					modelAsp,
					"--graph",
					graphAsp,
					"--max-undocumented",
					"0",
				]).status,
				0,
				"aspirational default Infinity -> exit 0",
			);
			const failAsp = runGate([
				"--model",
				modelAsp,
				"--graph",
				graphAsp,
				"--max-undocumented",
				"0",
				"--max-aspirational",
				"0",
			]);
			assert.equal(failAsp.status, 1, "aspirational over threshold -> exit 1");
			assert.match(
				failAsp.stderr,
				/1 aspirational \(max 0\)/,
				"names the aspirational count",
			);
			assert.match(
				failAsp.stderr,
				/\n {2}svc -> db/,
				"lists the aspirational edge (not the undocumented placeholder)",
			);
		},
		TEST_TIMEOUT,
	);

	// 5. usage error on missing required args.
	it(
		"gate usage error on missing args",
		() => {
			const usage = runGate(["--graph", graphCovered]);
			assert.equal(usage.status, 2, "missing --model exits 2");
			assert.match(
				usage.stderr,
				/--model and --graph are required/,
				"names the missing args",
			);
			assert.match(usage.stderr, /^usage:/m, "usage on stderr");
		},
		TEST_TIMEOUT,
	);

	// 6. `--key=value` form parses identically to `--key value` (regression: the old
	//    pairwise parser shifted every argument after an `=` flag).
	it(
		"gate accepts --key=value form",
		() => {
			const eq = runGate([
				`--model=${modelUndoc}`,
				`--graph=${graphUndoc}`,
				"--max-undocumented=0",
			]);
			assert.equal(
				eq.status,
				1,
				"equals-form flags must reach the same over-threshold verdict",
			);
			assert.match(
				eq.stderr,
				/2 undocumented edge\(s\) \(max 0\)/,
				"equals-form threshold applied",
			);
			assert.equal(
				runGate([
					`--model=${modelUndoc}`,
					`--graph=${graphUndoc}`,
					"--max-undocumented=2",
				]).status,
				0,
				"equals-form raised threshold passes",
			);
		},
		TEST_TIMEOUT,
	);

	// 7. malformed threshold FAILS CLOSED (usage exit 2) — `undoc > NaN` must never print OK.
	it(
		"gate fails closed on malformed thresholds",
		() => {
			const bad = runGate([
				"--model",
				modelUndoc,
				"--graph",
				graphUndoc,
				"--max-undocumented",
				"abc",
			]);
			assert.equal(
				bad.status,
				2,
				"non-numeric threshold is a usage error, not a pass",
			);
			assert.match(
				bad.stderr,
				/--max-undocumented needs a numeric value/,
				"names the bad flag",
			);
			const bare = runGate([
				"--model",
				modelUndoc,
				"--graph",
				graphUndoc,
				"--max-undocumented",
			]);
			assert.equal(
				bare.status,
				2,
				"bare threshold flag (no value) is a usage error",
			);
		},
		TEST_TIMEOUT,
	);

	afterAll(() => {
		rmSync(tmp, { recursive: true, force: true });
	});
});
