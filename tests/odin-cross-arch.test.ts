// odin-cross-arch.test.ts — `odin cross packet|run|ingest --role verify|sweep`: an
// architectural review's claims re-verified, or its findings swept for compounds, by a
// model elsewhere. The other model is always tests/fixtures/cross/fake-agy.mjs on a test
// PATH (tests/helpers/cross.ts): no test ever calls a model. Pinned: the packet is
// deterministic, repository-relative and gated before it is written; --input and
// --store (with --ids) load the same shape, and every broken input writes and sends
// nothing; verify ingest rejects row by row and lists the unanswered ids; sweep ingest
// rejects compound by compound and takes an empty sweep as honest; an escaping path is
// broken; ingest never writes the review store.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callCross, cleanupCrossFixtures, crossRepo } from "./helpers/cross.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);

afterEach(cleanupCrossFixtures);

const PRICE = ["export const price = (n) =>", "\tn * 2;", ""].join("\n");

/** crossRepo plus a committed `src/price.ts`, so evidence can span two files. */
const archRepo = () => {
	const r = crossRepo();
	writeFileSync(join(r.dir, "src/price.ts"), PRICE);
	r.git("add", "-A");
	r.git("commit", "-q", "-m", "price");
	return { ...r, rev: r.git("rev-parse", "HEAD") };
};
type Repo = ReturnType<typeof archRepo>;

const CAP = {
	path: "src/cart.ts",
	startLine: 2,
	endLine: 2,
	quoted: ["export const cap = 2;"],
};
const DOUBLE = {
	path: "src/price.ts",
	startLine: 2,
	endLine: 2,
	quoted: ["n * 2;"],
};

const claim = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	lens: "D",
	severity: "High",
	claim: `claim ${id}: the cap is hard-coded`,
	evidence: [CAP],
	...extra,
});

const sweepFinding = (id: string, ev = CAP) => ({
	id,
	lens: "D",
	severity: "Med",
	title: `finding ${id}`,
	what: `what ${id}`,
	evidence: [ev],
});

let seq = 0;
/** `value` written as a JSON file (a string as written) in the repo's io folder. */
const put = (r: Repo, value: unknown): string => {
	seq += 1;
	const file = join(r.io, `${seq}-input.json`);
	writeFileSync(
		file,
		typeof value === "string" ? value : JSON.stringify(value),
	);
	return file;
};

const packet = (r: Repo, role: string, ...source: string[]) => {
	const out = join(r.io, `${role}-packet-${++seq}.md`);
	const res = callCross(
		["packet", "--role", role, ...source, "--out", out],
		r.dir,
		r.env(),
	);
	return { ...res, out };
};

const ingest = (r: Repo, role: string, source: string[], answer: unknown) =>
	callCross(
		[
			"ingest",
			"--role",
			role,
			...source,
			"--file",
			put(r, answer),
			"--rev",
			r.rev,
			"--provider",
			"openai",
			"--model",
			"gpt-x",
		],
		r.dir,
		r.env(),
	);

const verifyRow = (id: string, tag = "Verified", extra = {}) => ({
	id,
	tag,
	justification: `${tag} at src/cart.ts:2`,
	evidence: [CAP],
	...extra,
});

const compound = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	headline: `compound ${id}`,
	kind: "shared-root",
	constituents: ["F1", "F2"],
	root_cause: "one constant drives two modules",
	why_it_compounds: "changing one breaks the other",
	evidence: [CAP, DOUBLE],
	severity: "High",
	...extra,
});

describe("odin cross packet --role verify", () => {
	it(
		"is deterministic and repository-relative, with each claim and the five tags",
		() => {
			const r = archRepo();
			const input = put(r, {
				target: "src",
				claims: [
					claim("L1-01", { resolved_by: "abc1234" }),
					{
						id: "L1-02",
						title: "title only",
						what: "what only",
						evidence: [{ ...CAP, endLine: null }],
					},
					{ id: "L1-03", what: "what only", evidence: [DOUBLE] },
				],
			});
			const first = packet(r, "verify", "--input", input);
			expect(first.status).toBe(0);
			expect(first.env.verdict).toBe("acceptable");
			const text = readFileSync(first.out, "utf-8");
			expect(first.env.data).toEqual({
				role: "verify",
				packet_path: first.out,
				packet_bytes: Buffer.byteLength(text),
				packet_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
				ids: ["L1-01", "L1-02", "L1-03"],
			});
			for (const want of [
				"### L1-01",
				"- **Claim:** claim L1-01: the cap is hard-coded",
				"- resolved-by: abc1234",
				"`src/cart.ts:2`",
				"export const cap = 2;",
				"- **Title:** title only",
				"- **What:** what only",
				"`src/price.ts:2`",
				"Target: `src`",
			])
				expect(text).toContain(want);
			for (const tag of [
				"Verified",
				"Weakened",
				"Falsified",
				"Resolved",
				"Unverifiable",
			])
				expect(text).toContain(`- **${tag}**:`);
			expect(text).not.toContain(r.dir);
			expect(text).not.toContain(r.io);
			const again = packet(r, "verify", "--input", input);
			expect(readFileSync(again.out, "utf-8")).toBe(text);
			expect(again.env.data?.packet_sha256).toBe(first.env.data?.packet_sha256);
		},
		TEST_TIMEOUT,
	);

	it(
		"--store reads the review store's findings, and --ids keeps those, in store order",
		() => {
			const r = archRepo();
			const store = put(r, {
				schema: 1,
				target: "src",
				findings: ["L0-01", "L0-02", "L0-03"].map((id) => ({
					id,
					lens: "G",
					severity: "High",
					title: `title ${id}`,
					what: `what ${id}`,
					why: `why ${id}`,
					evidence: [{ ...CAP, endLine: null }],
					status: "accepted",
				})),
			});
			const { status, env, out } = packet(
				r,
				"verify",
				"--store",
				store,
				"--ids",
				"L0-03,L0-01",
			);
			expect(status).toBe(0);
			expect(env.data?.ids).toEqual(["L0-01", "L0-03"]);
			const text = readFileSync(out, "utf-8");
			for (const want of [
				"- **Title:** title L0-01",
				"- **What:** what L0-01",
				"- **Why:** why L0-01",
			])
				expect(text).toContain(want);
			expect(text).not.toContain("- **Claim:**");
			expect(text).not.toContain("L0-02");
			expect(text).toContain("`src/cart.ts:2`");
		},
		TEST_TIMEOUT,
	);

	it(
		"a packet the pre-send gate hits is changes-required and nothing is written",
		() => {
			const r = archRepo();
			const token = ["ghp", "_", "A1b2C3d4".repeat(5)].join("");
			const input = put(r, {
				claims: [claim("L1-01", { claim: `the key is ${token}` })],
			});
			const { status, env, out } = packet(r, "verify", "--input", input);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data).toEqual({
				role: "verify",
				blocked: [expect.objectContaining({ rule_id: "github-token" })],
			});
			expect(JSON.stringify(env)).not.toContain(token);
			expect(existsSync(out)).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"every broken input is exit 2 with nothing written",
		() => {
			const r = archRepo();
			const json = (value: unknown) => put(r, value);
			const cases: (readonly string[])[] = [
				["--input", json({ claims: [] })],
				["--input", json({ claims: [claim("A")] }), "--ids", "B"],
				["--input", json({ claims: [claim("A")] }), "--ids", ","],
				["--input", json({ claims: [claim("A"), claim("A")] })],
				["--input", json("{ not json")],
				["--input", json({ claims: [{ id: "A" }] })],
				["--input", json({ claims: [claim("A", { extra: 1 })] })],
				[
					"--input",
					json({
						claims: [claim("A", { evidence: [{ ...CAP, path: "../x.ts" }] })],
					}),
				],
				["--input", json({ target: "/abs", claims: [claim("A")] })],
				[
					"--input",
					json({ claims: [claim("A")] }),
					"--store",
					json({ findings: [] }),
				],
				[],
				["--store", json({ target: "src" })],
				// A corrupt store: a finding with no id, a blank id, malformed evidence,
				// or evidence that is not a list never reads as "undefined" or as no proof.
				["--store", json({ findings: [{ lens: "Q", evidence: [CAP] }] })],
				["--store", json({ findings: [{ id: "  ", evidence: [CAP] }] })],
				[
					"--store",
					json({ findings: [{ id: "A", evidence: [{ path: "a.ts" }] }] }),
				],
				["--store", json({ findings: [{ id: "A", evidence: "a.ts:1" }] })],
				["--input", join(r.io, "missing.json")],
			];
			for (const source of cases) {
				const { status, env, out } = packet(r, "verify", ...source);
				expect(status, source.join(" ")).toBe(2);
				expect(env.verdict).toBe("broken");
				expect(existsSync(out), source.join(" ")).toBe(false);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"the review and scout roles take no --input, --store or --ids, and packet is verify or sweep only",
		() => {
			const r = archRepo();
			const input = put(r, { claims: [claim("A")] });
			for (const args of [
				[
					"ingest",
					"--role",
					"review",
					"--file",
					input,
					"--rev",
					r.rev,
					"--input",
					input,
				],
				[
					"run",
					"--role",
					"scout",
					"--packet",
					input,
					"--rev",
					r.rev,
					"--store",
					input,
				],
				[
					"ingest",
					"--role",
					"review",
					"--file",
					input,
					"--rev",
					r.rev,
					"--ids",
					"A",
				],
				[
					"packet",
					"--role",
					"review",
					"--input",
					input,
					"--out",
					join(r.io, "p.md"),
				],
				["packet", "--role", "verify", "--input", input],
				[
					"packet",
					"--role",
					"verify",
					"--input",
					input,
					"--out",
					join(r.io, "q.md"),
					"--rev",
					r.rev,
				],
				["ingest", "--role", "verify", "--file", input, "--rev", r.rev],
			]) {
				const { status, env } = callCross(args, r.dir, r.env());
				expect(status, args.join(" ")).toBe(2);
				expect(env.diagnostics.join("\n")).toContain("usage: odin cross");
			}
			expect(existsSync(join(r.io, "p.md"))).toBe(false);
			expect(existsSync(join(r.io, "q.md"))).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross packet --role sweep", () => {
	it(
		"holds the findings, the layers, the co-change pairs and the compound rules",
		() => {
			const r = archRepo();
			const input = put(r, {
				target: "src",
				layers: [{ n: 0, name: "Core", files: ["src/cart.ts"] }],
				findings: [sweepFinding("F1"), sweepFinding("F2", DOUBLE)],
				co_change: [
					{ a: "src/cart.ts", b: "src/price.ts", support: 4, conf: 0.8 },
				],
			});
			const { status, env, out } = packet(r, "sweep", "--input", input);
			expect(status).toBe(0);
			expect(env.data).toMatchObject({ role: "sweep", ids: ["F1", "F2"] });
			const text = readFileSync(out, "utf-8");
			for (const want of [
				"### F1 — finding F1",
				"- **What:** what F2",
				"`src/price.ts:2`",
				"- L0 Core: `src/cart.ts`",
				"- `src/cart.ts` <-> `src/price.ts` (support 4, conf 0.8)",
				"`compounding-remediation`",
				"`distributed-invariant`",
				"at least 2 distinct finding ids",
				"at least 2 distinct files",
				"`compounds: []`",
			])
				expect(text).toContain(want);
			expect(text).not.toContain(r.dir);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross ingest --role verify", () => {
	it(
		"rows for every id are acceptable; the rows carry the cross tags",
		() => {
			const r = archRepo();
			const input = put(r, {
				claims: [claim("A"), claim("B")],
			});
			const { status, env } = ingest(r, "verify", ["--input", input], {
				rows: [
					verifyRow("A"),
					{
						id: "B",
						tag: "Falsified",
						justification: "absent at src/cart.ts:9",
					},
				],
			});
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toEqual({
				role: "verify",
				driver: "t3",
				provider: "openai",
				model: "gpt-x",
				rev: r.rev,
				schema_version: 1,
				rejected_count: 0,
				rows: [
					{ ...verifyRow("A"), ingest_status: "ok" },
					{
						id: "B",
						tag: "Falsified",
						justification: "absent at src/cart.ts:9",
						ingest_status: "ok",
					},
				],
				unanswered: [],
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"rejects row by row, and an unanswered id makes it uncertain",
		() => {
			const r = archRepo();
			const ids = ["A", "B", "C", "D", "E", "F", "G"];
			const input = put(r, {
				claims: ids.map((id) => claim(id)),
			});
			const { status, env } = ingest(r, "verify", ["--input", input], {
				rows: [
					verifyRow("A", "Verified", { justification: "  " }),
					verifyRow("ZZ"),
					verifyRow("B"),
					verifyRow("B", "Weakened"),
					verifyRow("C", "Verified", {
						evidence: [{ ...CAP, quoted: ["not there"] }],
					}),
					{
						id: "D",
						tag: "Weakened",
						justification: "narrower at src/cart.ts:2",
					},
					{ id: "E", tag: "Resolved", justification: "fixed at src/cart.ts:2" },
					verifyRow("F", "Unverifiable", { evidence: [] }),
					verifyRow("G", "Falsified", {
						evidence: [{ ...CAP, path: "src/gone.ts" }],
					}),
				],
			});
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			const rows = (env.data?.rows ?? []) as Record<string, unknown>[];
			expect(
				rows.map((row) => [row.id, row.ingest_status, row.ingest_note]),
			).toEqual([
				["A", "rejected-by-ingest", "blank justification"],
				["ZZ", "rejected-by-ingest", "unknown id ZZ"],
				["B", "rejected-by-ingest", "id B is answered by more than one row"],
				["B", "rejected-by-ingest", "id B is answered by more than one row"],
				[
					"C",
					"rejected-by-ingest",
					expect.stringMatching(
						/^evidence\[0\]: quoted line 1 not found in src\/cart\.ts:2/,
					),
				],
				["D", "rejected-by-ingest", "Weakened needs evidence"],
				["E", "ok", undefined],
				["F", "ok", undefined],
				[
					"G",
					"rejected-by-ingest",
					expect.stringMatching(/^evidence\[0\]: src\/gone\.ts is not in /),
				],
			]);
			expect(env.data?.unanswered).toEqual(["A", "B", "C", "D", "G"]);
			expect(env.data?.rejected_count).toBe(7);
			expect(env.diagnostics).toContain("unanswered: A, B, C, D, G");
			expect(env.diagnostics).toContain(
				"ZZ: rejected by ingest: unknown id ZZ",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Verified row without evidence is rejected; every row rejected is uncertain",
		() => {
			const r = archRepo();
			const input = put(r, { claims: [claim("A")] });
			const { env } = ingest(r, "verify", ["--input", input], {
				rows: [verifyRow("A", "Verified", { evidence: [] })],
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.data?.unanswered).toEqual(["A"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"an escaping evidence path, or an answer missing its schema, is broken",
		() => {
			const r = archRepo();
			const input = put(r, { claims: [claim("A")] });
			for (const answer of [
				{
					rows: [
						verifyRow("A", "Verified", {
							evidence: [{ ...CAP, path: "C:/x.ts" }],
						}),
					],
				},
				{ rows: [{ id: "A", tag: "Maybe", justification: "x" }] },
				{ findings: [] },
			]) {
				const { status, env } = ingest(r, "verify", ["--input", input], answer);
				expect(status, JSON.stringify(answer)).toBe(2);
				expect(env.verdict).toBe("broken");
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"ingest from --store --ids never writes the review store or anything under .odin/artifacts",
		() => {
			const r = archRepo();
			const dir = join(r.dir, ".odin", "artifacts", "architecture-reviews");
			mkdirSync(dir, { recursive: true });
			const store = join(dir, "review.json");
			const body = `${JSON.stringify({
				schema: 1,
				findings: [
					{ id: "L0-01", lens: "G", evidence: [CAP], status: "accepted" },
					{ id: "L0-02", lens: "G", evidence: [CAP], status: "accepted" },
				],
			})}\n`;
			writeFileSync(store, body);
			const { status, env } = ingest(
				r,
				"verify",
				["--store", store, "--ids", "L0-02"],
				{ rows: [verifyRow("L0-02", "Resolved")] },
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data?.unanswered).toEqual([]);
			expect(readFileSync(store, "utf-8")).toBe(body);
			expect(
				readdirSync(join(r.dir, ".odin", "artifacts"), { recursive: true }),
			).toEqual([
				"architecture-reviews",
				join("architecture-reviews", "review.json"),
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross ingest --role sweep", () => {
	const input = (r: Repo) =>
		put(r, {
			findings: [
				sweepFinding("F1"),
				sweepFinding("F2", DOUBLE),
				sweepFinding("F3"),
			],
		});

	it(
		"an empty sweep is honest: acceptable",
		() => {
			const r = archRepo();
			const { status, env } = ingest(r, "sweep", ["--input", input(r)], {
				compounds: [],
			});
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toMatchObject({
				role: "sweep",
				compounds: [],
				rejected_count: 0,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"rejects compound by compound; one grounded compound keeps it acceptable",
		() => {
			const r = archRepo();
			const { status, env } = ingest(r, "sweep", ["--input", input(r)], {
				compounds: [
					compound("IX-1"),
					compound("IX-2", { root_cause: " " }),
					compound("IX-3", { headline: "" }),
					compound("IX-4", { why_it_compounds: "\t" }),
					compound("IX-5", { constituents: ["F1", "F9"] }),
					compound("IX-6", { constituents: ["F1", "F1"] }),
					compound("IX-7", {
						evidence: [CAP, { ...DOUBLE, quoted: ["nope"] }],
					}),
					compound("IX-8", { evidence: [CAP, { ...CAP }] }),
					compound("IX-9", {
						evidence: [CAP, { ...CAP, path: "./src/cart.ts" }],
					}),
				],
			});
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			const got = (
				(env.data?.compounds ?? []) as Record<string, unknown>[]
			).map((c) => [c.id, c.ingest_note]);
			expect(got).toEqual([
				["IX-1", undefined],
				["IX-2", "blank root_cause"],
				["IX-3", "blank headline"],
				["IX-4", "blank why_it_compounds"],
				["IX-5", "unknown constituent(s): F9"],
				["IX-6", "fewer than 2 distinct constituents"],
				[
					"IX-7",
					expect.stringMatching(
						/^evidence\[1\]: quoted line 1 not found in src\/price\.ts:2/,
					),
				],
				["IX-8", "evidence from fewer than 2 distinct files"],
				["IX-9", "evidence from fewer than 2 distinct files"],
			]);
			expect(env.data?.rejected_count).toBe(8);
		},
		TEST_TIMEOUT,
	);

	it(
		"every compound rejected is uncertain; an escaping path is broken",
		() => {
			const r = archRepo();
			const rejected = ingest(r, "sweep", ["--input", input(r)], {
				compounds: [compound("IX-1", { constituents: ["F1"] })],
			});
			expect(rejected.env.verdict).toBe("uncertain");
			const escaping = ingest(r, "sweep", ["--input", input(r)], {
				compounds: [
					compound("IX-1", { evidence: [CAP, { ...DOUBLE, path: "/etc/x" }] }),
				],
			});
			expect(escaping.status).toBe(2);
			expect(escaping.env.verdict).toBe("broken");
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross run --role verify|sweep", () => {
	it(
		"runs the fake agy on the packet and ingests against the input's ids",
		() => {
			const r = archRepo();
			const source = put(r, {
				claims: [claim("A"), claim("B")],
			});
			const built = packet(r, "verify", "--input", source);
			r.answer({ rows: [verifyRow("A")] });
			const { status, env } = callCross(
				[
					"run",
					"--role",
					"verify",
					"--input",
					source,
					"--packet",
					built.out,
					"--rev",
					r.rev,
				],
				r.dir,
				r.env(),
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data).toMatchObject({
				role: "verify",
				driver: "agy",
				unanswered: ["B"],
			});
			expect(r.agyLog().packetRead).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"a sweep run with an empty answer is acceptable; run needs --input or --store",
		() => {
			const r = archRepo();
			const source = put(r, {
				findings: [sweepFinding("F1"), sweepFinding("F2", DOUBLE)],
			});
			const built = packet(r, "sweep", "--input", source);
			r.answer({ compounds: [] });
			const ok = callCross(
				[
					"run",
					"--role",
					"sweep",
					"--input",
					source,
					"--packet",
					built.out,
					"--rev",
					r.rev,
				],
				r.dir,
				r.env(),
			);
			expect(ok.status).toBe(0);
			expect(ok.env.verdict).toBe("acceptable");
			const missing = callCross(
				["run", "--role", "sweep", "--packet", built.out, "--rev", r.rev],
				r.dir,
				r.env(),
			);
			expect(missing.status).toBe(2);
		},
		TEST_TIMEOUT,
	);
});
