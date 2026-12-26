// evidence-reviews.test.ts — the reviews gate in-process (src/evidence-reviews.ts) over a
// fixture repository (tests/helpers/evidence.ts): open deep-review blockers fail it, a
// minor finding does not, and a feature folder's cross-review results are discovered.
// Only a `--role review` cross record counts, its envelope honoured; an absolute
// `--review` path is read as given; a review folder that cannot be read is broken.

import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRange } from "../src/evidence-range.ts";
import { reviewsGate } from "../src/evidence-reviews.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";

afterEach(cleanupEvidenceFixtures);

const STORE = ".odin/artifacts/reviews/r.json";

/** A branch with one commit past main, and the reviews gate over it. */
const branch = () => {
	const r = evidenceRepo();
	const head = r.commit("feat: one\n");
	const gate = () =>
		reviewsGate(resolveRange(r.dir, { base: "main", head: "HEAD" }), []).gate;
	const store = (findings: Record<string, unknown>[]) =>
		r.put(
			STORE,
			JSON.stringify({
				schema: 1,
				target: "x",
				review: { branch: "feat/x", commit: head },
				findings,
			}),
		);
	return { ...r, head, gate, store };
};

const dr = (severity: string, status: string) => ({
	kind: "dr",
	lens: "Q",
	severity,
	status,
});

describe("reviewsGate: deep-review blockers", () => {
	it("fails on an open important finding at head", () => {
		const b = branch();
		b.store([dr("important", "open"), dr("critical", "accepted")]);
		expect(b.gate()).toMatchObject({
			state: "failed",
			why: "1 open review blocker(s)",
		});
	});

	it("fails on merge_status: blocked with no open finding", () => {
		const b = branch();
		b.store([dr("important", "accepted")]);
		b.put(
			".odin/artifacts/reviews/r.md",
			`---\nmerge_status: blocked\ncommit: ${b.head}\n---\n\n# R\n`,
		);
		expect(b.gate()).toMatchObject({
			state: "failed",
			why: "1 open review blocker(s)",
		});
	});

	it("passes with only an open minor finding", () => {
		const b = branch();
		b.store([dr("minor", "open")]);
		expect(b.gate().state).toBe("passed");
	});

	it("counts a qualifying unique external finding once in sourcesDetail, not twice", () => {
		const b = branch();
		b.store([
			{
				kind: "dr",
				id: "E1",
				lens: "E",
				source: "external:coderabbitai",
				title: "unique catch",
				severity: "important",
				status: "accepted",
				verify: "Verified",
				evidence: [{ path: "src/a.ts", startLine: 10, quoted: ["x"] }],
			},
		]);
		expect(b.gate()).toMatchObject({
			state: "passed",
			detail: "1 store(s), external:coderabbitai 1",
		});
	});
});

describe("reviewsGate: feature-folder cross reviews", () => {
	it("discovers a feature's cross-review results whose rev is in range", () => {
		const b = branch();
		const cross = (path: string) =>
			b.put(
				path,
				JSON.stringify({
					schema_version: 1,
					role: "review",
					rev: b.head,
					provider: "p",
					model: "m",
					findings: [],
				}),
			);
		cross(".odin/artifacts/features/alpha/reviews/cross-review-1.json");
		cross(
			".odin/artifacts/features/alpha/slices/01-s1/reviews/cross-review-2.json",
		);
		expect(b.gate()).toMatchObject({
			state: "passed",
			detail: "2 store(s)",
		});
	});
});

type Branch = ReturnType<typeof branch>;

const CROSS = ".odin/artifacts/features/alpha/reviews/cross-review-1.json";

/** An `odin cross` result's data at the branch head. */
const crossData = (b: Branch, role = "review") => ({
	schema_version: 1,
	role,
	rev: b.head,
	provider: "p",
	model: "m",
	findings: [],
});

/** The reviews gate and notes over the branch: discovered, or `paths` given. */
const reviewed = (b: Branch, paths: readonly string[] = []) =>
	reviewsGate(resolveRange(b.dir, { base: "main", head: "HEAD" }), paths);

describe("reviewsGate: only a real cross review counts", () => {
	const envelope = (extra: Record<string, unknown>) => ({
		contract: 1,
		command: "cross",
		summary: "s",
		diagnostics: [],
		...extra,
	});

	for (const role of ["scout", "verify", "sweep"])
		it(`never passes on a cross ${role} record, and names its role`, () => {
			const b = branch();
			b.put(CROSS, JSON.stringify(crossData(b, role)));
			const { gate, notes } = reviewed(b);
			expect(gate.state).toBe("not run");
			expect(notes.join("\n")).toContain(`cross ${role} record`);
		});

	it("is broken on a broken odin cross envelope given with --review", () => {
		const b = branch();
		b.put(
			CROSS,
			JSON.stringify(
				envelope({ status: "broken", data: null, summary: "agy timed out" }),
			),
		);
		expect(reviewed(b, [CROSS]).gate).toMatchObject({
			state: "broken",
			why: expect.stringContaining("agy timed out"),
		});
	});

	it.each([
		{ verdict: "uncertain", state: "uncertain" },
		{ verdict: "changes-required", state: "failed" },
		{ verdict: "acceptable", state: "passed" },
	])(
		"an ok envelope with verdict $verdict whose findings parsed reads $state",
		(row) => {
			const b = branch();
			const data = crossData(b);
			b.put(
				CROSS,
				JSON.stringify(envelope({ status: "ok", verdict: row.verdict, data })),
			);
			expect(reviewed(b).gate.state).toBe(row.state);
		},
	);
});

describe("reviewsGate: evidence inputs", () => {
	const gateOf = (b: Branch, paths: readonly string[] = []) =>
		reviewed(b, paths).gate;

	it("reads an absolute --review path as given", () => {
		const b = branch();
		const abs = b.put(
			".odin/artifacts/reviews/c.json",
			JSON.stringify(crossData(b)),
		);
		expect(gateOf(b, [abs]).state).toBe("passed");
	});

	it("discovers a cross review saved under .odin/evidence/**/reviews/", () => {
		const b = branch();
		b.put(
			".odin/evidence/features/alpha/reviews/cross-review-1.json",
			JSON.stringify(crossData(b)),
		);
		expect(gateOf(b)).toMatchObject({ state: "passed", detail: "1 store(s)" });
	});

	// odin#122: the card is read by others.
	it("names a store it cannot read from the repository on, by its error code", () => {
		const b = branch();
		const said = (given: string) => gateOf(b, [given]).why;
		const missing = "r/in.json: cannot be read (ENOENT)";
		expect(said("r/in.json")).toBe(missing);
		expect(said(join(b.dir, "r", "in.md"))).toBe(missing);
		expect(said("./r/in.json")).toBe(missing);
		const outside = join(dirname(b.dir), "no-such-folder", "out.json");
		expect(said(outside)).toBe("out.json: cannot be read (ENOENT)");
	});

	it("names a corrupt store from the repository on, and quotes nothing of it", () => {
		const b = branch();
		const abs = b.put(STORE, "secret words, no JSON\n");
		const corrupt = { state: "broken", why: `${STORE}: not JSON` };
		expect(gateOf(b, [abs])).toMatchObject(corrupt);
		expect(gateOf(b)).toMatchObject(corrupt);
	});

	const REVIEWS_DIR = ".odin/artifacts/reviews";

	it("is broken, never a throw, when a review folder is a file", () => {
		const b = branch();
		b.put(REVIEWS_DIR, "not a folder\n");
		expect(gateOf(b)).toMatchObject({
			state: "broken",
			why: expect.stringContaining(REVIEWS_DIR),
		});
	});

	it("is broken, never not run, when a review folder is a dangling link", (ctx) => {
		const b = branch();
		const why = danglingLink(join(b.dir, REVIEWS_DIR));
		if (why !== undefined) ctx.skip(why);
		expect(gateOf(b)).toMatchObject({
			state: "broken",
			why: expect.stringContaining("dangling"),
		});
	});
});
