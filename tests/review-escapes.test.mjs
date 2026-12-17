// review-escapes.test.mjs: an escape is a deep-review, validate or external bot
// (CodeRabbit) finding rated important or critical on a file of a slice where a reduced
// review ran: slice-verifier skipped on `odin drift`'s word, or the code reviewer read a
// fix packet. review-yield.mjs readEscapes counts them per feature, with how many
// reduced runs there were and how large fix packets were next to full ones; `odin stats`
// shows them as `review_escapes`.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readEscapes } from "../skills/_shared/review-yield.mjs";
import { reviewSections } from "../src/stats-reviews.ts";

const SCRIPT = fileURLToPath(
	new URL("../skills/_shared/review-yield.mjs", import.meta.url),
);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const odinDir = (files) => {
	const top = mkdtempSync(join(tmpdir(), "review-escapes-"));
	dirs.push(top);
	const root = join(top, ".odin");
	for (const [rel, value] of Object.entries(files)) {
		const path = join(root, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(
			path,
			typeof value === "string" ? value : JSON.stringify(value),
		);
	}
	return root;
};

const SLICES = "evidence/features/feat-a/slices";

const drift = (verifier, changed) => ({
	contract: 1,
	command: "drift",
	status: "ok",
	data: { verifier, feature: "feat-a", slice_id: "s2", changed },
});

const fixPacket = (packet, changed, ratio) => ({
	contract: 1,
	command: "fix-packet",
	status: "ok",
	data: { packet, changed, ratio, full_bytes: 1000, fix_bytes: ratio * 1000 },
});

const finding = (lens, severity, path, extra = {}) => ({
	kind: "dr",
	lens,
	severity,
	status: "open",
	evidence: [{ path, startLine: 3 }],
	...extra,
});

const STORE = {
	findings: [
		finding("Q", "important", "src/a.ts"),
		finding("E", "critical", "src/b.ts", { source: "external:coderabbitai" }),
		finding("S", "suggestion", "src/a.ts"),
		finding("Q", "critical", "src/a.ts", { status: "withdrawn" }),
		finding("Q", "critical", "src/elsewhere.ts"),
	],
};

const VALIDATION = `## Findings

| source | codebase-loc | severity | finding |
| --- | --- | --- | --- |
| validate | \`tests/a.test.ts:3\` | blocker | VALIDATE-MARK |
| validate | \`src/c.ts:1\` | concern | not reduced |
`;

const FILES = {
	[`${SLICES}/02-s2/drift-1.json`]: drift("skip", [
		"src/a.ts",
		"tests/a.test.ts",
	]),
	[`${SLICES}/03-s3/drift-1.json`]: drift("run", ["src/c.ts"]),
	[`${SLICES}/03-s3/fix-packet-candidate-2.json`]: fixPacket(
		"fix",
		["src/b.ts"],
		0.4,
	),
	[`${SLICES}/04-s4/fix-packet-candidate-2.json`]: fixPacket(
		"full",
		["src/c.ts"],
		0.8,
	),
	"artifacts/reviews/feat-a-review.json": STORE,
	"artifacts/validation/feat-a_final.md": VALIDATION,
};

describe("readEscapes", () => {
	it("counts important and critical late findings on the files of reduced runs, per feature", () => {
		const out = readEscapes([odinDir(FILES)]);
		expect(out.unreadable).toEqual([]);
		expect(out.verifier_skipped).toBe(1);
		expect(out.fix_packets).toBe(1);
		expect(out.fix_packet_ratio).toBe(0.4);
		expect(out.features).toEqual([
			{ feature: "feat-a", critical: 2, important: 1 },
		]);
		expect(out.escapes).toEqual([
			{
				feature: "feat-a",
				slice: "02-s2",
				reduced: "verifier-skipped",
				path: "src/a.ts",
				severity: "important",
				source: "deep-review:Q",
			},
			{
				feature: "feat-a",
				slice: "03-s3",
				reduced: "fix-packet",
				path: "src/b.ts",
				severity: "critical",
				source: "external:coderabbitai",
			},
			{
				feature: "feat-a",
				slice: "02-s2",
				reduced: "verifier-skipped",
				path: "tests/a.test.ts",
				severity: "critical",
				source: "validate",
			},
		]);
	});

	it("names a reduced-run record it cannot read, never counting it as none", () => {
		const out = readEscapes([
			odinDir({ ...FILES, [`${SLICES}/05-s5/drift-1.json`]: "{not json" }),
		]);
		expect(out.unreadable).toHaveLength(1);
		expect(out.unreadable[0]).toMatch(/05-s5[\\/]drift-1\.json: /);
	});
});

describe("odin stats review_escapes", () => {
	it("is unavailable with why when no reduced run was recorded", () => {
		const root = odinDir({ "artifacts/reviews/feat-a-review.json": STORE });
		const { escapes } = reviewSections([root], { since: false, branch: false });
		expect(escapes).toEqual({
			status: "unavailable",
			reason: `no reduced review run (drift skip or fix packet) recorded under ${root}`,
		});
	});

	it("shows the escape counts and fix packet sizes", () => {
		const root = odinDir(FILES);
		const { escapes } = reviewSections([root], { since: false, branch: false });
		expect(escapes).toMatchObject({
			status: "ok",
			complete: true,
			verifier_skipped: 1,
			fix_packets: 1,
			fix_packet_ratio: 0.4,
			features: [{ feature: "feat-a", critical: 2, important: 1 }],
		});
	});
});

describe("review-yield.mjs CLI", () => {
	it("prints the escapes and fix packet sizes after the yield table", () => {
		const res = spawnSync(
			process.execPath,
			[SCRIPT, "--root", odinDir(FILES)],
			{
				encoding: "utf8",
			},
		);
		expect(res.stdout).toContain(
			"reduced runs: 1 verifier skipped, 1 fix packets (average 0.4 of full)\n",
		);
		expect(res.stdout).toContain(
			"escapes: feat-a | critical 2 | important 1\n",
		);
	});
});
