// odin-cross-ingest.test.ts — `odin cross ingest`: a cross-model result made elsewhere
// (the T3 delegate_task path) checked and normalised like a run's, spawning nothing.
// Pinned: a quote not at the revision rejects only its finding; every finding rejected
// is uncertain; invalid JSON, a missing field or a path that escapes the repository
// breaks the whole result; a scout's honest "fewer than two" (a reason with words in
// it) is valid; a t3 result keeps its driver, provider and model, `--driver agy` records
// a headless agy answer as agy and an unknown driver is a usage error; a quote of the empty
// line past a file's final newline is never found; a git read that fails for another
// reason than a missing path is broken for its finding, never cached, and uncertain.

import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { answerSchemaFile } from "../src/cross-result.ts";
import { validate } from "../src/json-schema-check.ts";
import {
	CART,
	callCross,
	cleanupCrossFixtures,
	crossRepo,
	finding,
} from "./helpers/cross.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(30_000);

afterEach(cleanupCrossFixtures);

const OPTION = {
	n: 1,
	mechanism: "a closed list of capacities",
	fails_when: "a cart of size 0 -> every add rejected",
	fails_at: "src/cart.ts:4",
	switch_cost: "one module",
	grounding: "src/cart.ts:2",
};

/** `odin cross ingest` of `value` (a string as written) for `role`. */
const ingest = (
	r: ReturnType<typeof crossRepo>,
	role: string,
	value: unknown,
	...extra: string[]
) => {
	const file = join(r.io, `${role}-result-${Math.random()}.json`);
	writeFileSync(
		file,
		typeof value === "string" ? value : JSON.stringify(value),
	);
	return callCross(
		["ingest", "--role", role, "--file", file, "--rev", r.rev, ...extra],
		r.dir,
		r.env(),
	);
};

describe("odin cross ingest of a review", () => {
	it(
		"a t3 result is normalised with driver t3, its provider and model",
		() => {
			const r = crossRepo();
			const { status, env } = ingest(
				r,
				"review",
				{ findings: [finding("F1")] },
				"--driver",
				"t3",
				"--provider",
				"openai",
				"--model",
				"gpt-x",
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).toEqual({
				role: "review",
				driver: "t3",
				provider: "openai",
				model: "gpt-x",
				rev: r.rev,
				schema_version: 1,
				findings: [{ ...finding("F1"), ingest_status: "ok" }],
				rejected_count: 0,
			});
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"--driver agy records a headless agy answer as agy; an unknown driver is a usage error",
		() => {
			const r = crossRepo();
			const answer = { findings: [finding("F1")] };
			const agy = ingest(
				r,
				"review",
				answer,
				"--driver",
				"agy",
				"--provider",
				"agy",
				"--model",
				"gemini-x",
			);
			expect(agy.status).toBe(0);
			expect(agy.env.data).toMatchObject({
				driver: "agy",
				provider: "agy",
				model: "gemini-x",
			});
			expect(agy.env.summary).toContain("by agy agy/gemini-x");
			const unknown = ingest(r, "review", answer, "--driver", "codex");
			expect(unknown.status).toBe(2);
			expect(unknown.env.summary).toMatch(/unknown driver: codex/);
			expect(r.spawned()).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"one quote not at the revision rejects that finding only; the others stay ok",
		() => {
			const r = crossRepo();
			// The file changes after the revision: quotes are read at --rev, not on disk.
			writeFileSync(join(r.dir, "src/cart.ts"), "export const cap = 9;\n");
			const twoLines = {
				...finding("F3", [
					"export const add = (items, item) =>",
					"items.length >= cap ? items : [...items, item];",
				]),
				evidence: [
					{
						path: "src/cart.ts",
						startLine: 3,
						endLine: 4,
						quoted: [
							"export const add = (items, item) =>",
							"items.length >= cap ? items : [...items, item];",
						],
					},
				],
			};
			const { env } = ingest(r, "review", {
				findings: [
					finding("F1"),
					finding("F2", ["export const cap = 9;"]),
					twoLines,
					finding("F4", ["export const cap = 2;"], "src/missing.ts"),
				],
			});
			expect(env.verdict).toBe("acceptable");
			const findings = (env.data?.findings ?? []) as Record<string, unknown>[];
			expect(findings.map((f) => f.ingest_status)).toEqual([
				"ok",
				"rejected-by-ingest",
				"ok",
				"rejected-by-ingest",
			]);
			expect(findings[1]?.ingest_note).toMatch(
				/evidence\[0\]: quoted line 1 not found in src\/cart\.ts:2 \(±3\) at /,
			);
			expect(findings[3]?.ingest_note).toMatch(/src\/missing\.ts is not in/);
			expect(env.data?.rejected_count).toBe(2);
			expect(CART).toContain("export const cap = 2;");
		},
		TEST_TIMEOUT,
	);

	it(
		"quotes out of order, or outside startLine..endLine ±3, are rejected",
		() => {
			const r = crossRepo();
			const at = (startLine: number, quoted: string[]) => ({
				...finding("F"),
				evidence: [
					{ path: "src/cart.ts", startLine, endLine: startLine, quoted },
				],
			});
			const reversed = at(2, [
				"export const cap = 2;",
				"export const name = 'cart';",
			]);
			const far = { ...at(30, ["export const cap = 2;"]) };
			const { env } = ingest(r, "review", { findings: [reversed, far] });
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toMatch(/every finding was rejected/);
			expect(env.data?.rejected_count).toBe(2);
		},
		scaled(120_000),
	);

	it(
		"the final newline adds no line: a quote of the empty line past the end is rejected",
		() => {
			const r = crossRepo();
			const pastEnd = {
				...finding("F"),
				evidence: [
					{ path: "src/cart.ts", startLine: 5, endLine: 5, quoted: [""] },
				],
			};
			const { env } = ingest(r, "review", { findings: [pastEnd] });
			const findings = (env.data?.findings ?? []) as Record<string, unknown>[];
			expect(findings.map((f) => f.ingest_status)).toEqual([
				"rejected-by-ingest",
			]);
			expect(env.verdict).toBe("uncertain");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["not JSON", "{ findings: ["],
		["a missing field", { findings: [{ ...finding("F1"), claim: undefined }] }],
		[
			"an unknown severity",
			{ findings: [{ ...finding("F1"), severity: "huge" }] },
		],
		[
			"an absolute path",
			{ findings: [finding("F1", undefined, "/etc/passwd")] },
		],
		[
			"a Windows drive path",
			{ findings: [finding("F1", undefined, "C:/x/cart.ts")] },
		],
		[
			"a .. path",
			{ findings: [finding("F1", undefined, "src/../../cart.ts")] },
		],
	])(
		"%s breaks the whole result",
		(_, value) => {
			const r = crossRepo();
			const { status, env } = ingest(r, "review", value);
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
		},
		TEST_TIMEOUT,
	);

	it(
		"a git show that fails for another reason than a missing path is broken, never cached as not in the revision (R1)",
		() => {
			const r = crossRepo();
			const blob = r.git("rev-parse", `${r.rev}:src/cart.ts`);
			const loose = join(
				r.dir,
				".git",
				"objects",
				blob.slice(0, 2),
				blob.slice(2),
			);
			chmodSync(loose, 0o644);
			rmSync(loose);
			const { env } = ingest(r, "review", {
				findings: [
					finding("F1"),
					finding("F2"),
					finding("F3", ["x"], "src/gone.ts"),
				],
			});
			expect(env.verdict).toBe("uncertain");
			const notes = (
				env.data as { findings: { id: string; ingest_note?: string }[] }
			).findings.map((f) => f.ingest_note ?? "");
			for (const note of notes.slice(0, 2)) {
				expect(note).toMatch(/broken: cannot read src\/cart\.ts at \w+ \(.+\)/);
				expect(note).not.toContain("is not in");
			}
			expect(notes[2]).toContain("src/gone.ts is not in");
			expect(env.diagnostics.join("\n")).toMatch(/^broken: /m);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross ingest of a scout", () => {
	it(
		"options and an honest fewer_than_two_reason are valid",
		() => {
			const r = crossRepo();
			const two = ingest(r, "scout", {
				options: [OPTION, { ...OPTION, n: 2, fails_at: "n/a" }],
			});
			expect(two.env.verdict).toBe("acceptable");
			expect(two.env.data).toMatchObject({
				role: "scout",
				driver: "t3",
				options: [
					{ ...OPTION, ingest_status: "ok" },
					{ ...OPTION, n: 2, fails_at: "n/a", ingest_status: "ok" },
				],
				rejected_count: 0,
			});
			const one = ingest(r, "scout", {
				options: [OPTION],
				fewer_than_two_reason: "the rule has one seam",
				anchored: "the packet named a write-ahead log",
			});
			expect(one.env.verdict).toBe("acceptable");
			expect(one.env.data).toMatchObject({
				fewer_than_two_reason: "the rule has one seam",
				anchored: "the packet named a write-ahead log",
			});
			expect(one.env.diagnostics).toContain(
				"cross model was anchored: the packet named a write-ahead log",
			);
			const lonely = ingest(r, "scout", { options: [OPTION] });
			expect(lonely.env.verdict).toBe("uncertain");
		},
		TEST_TIMEOUT,
	);

	it.each([
		["an empty", ""],
		["a whitespace-only", " \t\n "],
	])(
		"%s fewer_than_two_reason is no reason: uncertain; a blank anchored is no diagnostic",
		(_, blank) => {
			const r = crossRepo();
			const { env } = ingest(r, "scout", {
				options: [OPTION],
				fewer_than_two_reason: blank,
				anchored: blank,
			});
			expect(env.verdict).toBe("uncertain");
			expect(env.summary).toMatch(/no fewer_than_two_reason/);
			expect(env.diagnostics.some((d) => d.includes("anchored"))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"the scout driver schema states the fails_at format with description and pattern",
		() => {
			const driverSchema = answerSchemaFile("scout");
			const failsAt = (
				(
					(driverSchema.properties as Record<string, Record<string, unknown>>)
						.options.items as Record<string, Record<string, unknown>>
				).properties as Record<string, Record<string, unknown>>
			).fails_at;
			expect(typeof failsAt.description).toBe("string");
			expect(failsAt.description).toContain("n/a");
			expect(failsAt.description).toContain("path:line");
			expect(typeof failsAt.pattern).toBe("string");
			expect(
				validate(
					{ options: [OPTION, { ...OPTION, n: 2, fails_at: "n/a" }] },
					driverSchema,
				),
			).toEqual([]);
			expect(
				validate(
					{ options: [{ ...OPTION, fails_at: "src/cart.ts:12-20" }] },
					driverSchema,
				),
			).toEqual([]);
			expect(
				validate(
					{ options: [{ ...OPTION, fails_at: "src/cart.ts" }] },
					driverSchema,
				).length,
			).toBeGreaterThan(0);
		},
		TEST_TIMEOUT,
	);

	it(
		"a line range in fails_at is accepted as its first line; a reversed range rejects only that option",
		() => {
			const r = crossRepo();
			const range = ingest(r, "scout", {
				options: [
					{ ...OPTION, n: 1, fails_at: "src/cart.ts:12-20" },
					{ ...OPTION, n: 2, fails_at: "n/a" },
				],
			});
			expect(range.status).toBe(0);
			expect(range.env.verdict).toBe("acceptable");
			expect(range.env.data).toMatchObject({
				rejected_count: 0,
				options: [
					{ ...OPTION, n: 1, fails_at: "src/cart.ts:12", ingest_status: "ok" },
					{ ...OPTION, n: 2, fails_at: "n/a", ingest_status: "ok" },
				],
			});

			const reversed = ingest(r, "scout", {
				options: [
					OPTION,
					{ ...OPTION, n: 2, fails_at: "n/a" },
					{ ...OPTION, n: 3, fails_at: "src/cart.ts:20-12" },
				],
			});
			expect(reversed.status).toBe(0);
			expect(reversed.env.verdict).toBe("acceptable");
			const options = (reversed.env.data?.options ?? []) as Record<
				string,
				unknown
			>[];
			expect(options.map((o) => o.ingest_status)).toEqual([
				"ok",
				"ok",
				"rejected-by-ingest",
			]);
			expect(options[2]?.ingest_note).toContain('"src/cart.ts:20-12"');
			expect(reversed.env.diagnostics.join("\n")).toContain(
				'option 3: rejected by ingest: fails_at has reversed line range: "src/cart.ts:20-12"',
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"one bad fails_at rejects only that option, keeps the good options and shows the refused value",
		() => {
			const r = crossRepo();
			const oneGoodOneBad = ingest(r, "scout", {
				options: [OPTION, { ...OPTION, n: 2, fails_at: "src/cart.ts" }],
			});
			expect(oneGoodOneBad.status).toBe(0);
			// Only 1 valid option remains with no fewer_than_two_reason -> uncertain, never broken.
			expect(oneGoodOneBad.env.verdict).toBe("uncertain");
			expect(oneGoodOneBad.env.data).toMatchObject({
				rejected_count: 1,
				options: [
					{ ...OPTION, ingest_status: "ok" },
					{
						...OPTION,
						n: 2,
						fails_at: "src/cart.ts",
						ingest_status: "rejected-by-ingest",
						ingest_note: 'fails_at is neither n/a nor path:line: "src/cart.ts"',
					},
				],
			});
			expect(oneGoodOneBad.env.diagnostics).toContain(
				'option 2: rejected by ingest: fails_at is neither n/a nor path:line: "src/cart.ts"',
			);

			// Two good options + one bad -> acceptable with rejected_count 1.
			const twoGoodOneBad = ingest(r, "scout", {
				options: [
					OPTION,
					{ ...OPTION, n: 2, fails_at: "n/a" },
					{ ...OPTION, n: 3, fails_at: "when the queue overflows" },
				],
			});
			expect(twoGoodOneBad.status).toBe(0);
			expect(twoGoodOneBad.env.verdict).toBe("acceptable");
			expect(twoGoodOneBad.env.data?.rejected_count).toBe(1);
			expect(twoGoodOneBad.env.diagnostics).toContain(
				'option 3: rejected by ingest: fails_at is neither n/a nor path:line: "when the queue overflows"',
			);

			// Every option rejected -> uncertain even if fewer_than_two_reason is set.
			const allBad = ingest(r, "scout", {
				options: [{ ...OPTION, n: 1, fails_at: "src/cart.ts" }],
				fewer_than_two_reason: "one seam",
			});
			expect(allBad.status).toBe(0);
			expect(allBad.env.verdict).toBe("uncertain");
			expect(allBad.env.summary).toMatch(/every option was rejected/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a refused fails_at that trips the pre-send gate is withheld from diagnostics and ingest_note",
		() => {
			const r = crossRepo();
			const token = ["ghp", "_".concat("a".repeat(36))].join("");
			const privateFile = join(r.io, "private-terms.txt");
			writeFileSync(privateFile, "ProjectSecretCodename\n");
			const file = join(r.io, "scout-gated.json");
			writeFileSync(
				file,
				JSON.stringify({
					options: [
						OPTION,
						{ ...OPTION, n: 2, fails_at: token },
						{ ...OPTION, n: 3, fails_at: ".env" },
						{ ...OPTION, n: 4, fails_at: "ProjectSecretCodename" },
					],
				}),
			);
			const { status, env } = callCross(
				["ingest", "--role", "scout", "--file", file, "--rev", r.rev],
				r.dir,
				r.env({ ODIN_PRIVATE_TERMS: privateFile }),
			);
			expect(status).toBe(0);
			const diagnosticsText = env.diagnostics.join("\n");
			expect(diagnosticsText).not.toContain(token);
			expect(diagnosticsText).not.toContain(".env");
			expect(diagnosticsText).not.toContain("ProjectSecretCodename");
			const options = (env.data?.options ?? []) as Record<string, unknown>[];
			for (const opt of options.slice(1)) {
				expect(opt.ingest_status).toBe("rejected-by-ingest");
				expect(opt.ingest_note).toBe(
					"fails_at is neither n/a nor path:line: <value withheld: it holds a gate hit>",
				);
			}
			expect(env.diagnostics).toEqual([
				"option 2: rejected by ingest: fails_at is neither n/a nor path:line: <value withheld: it holds a gate hit>",
				"option 3: rejected by ingest: fails_at is neither n/a nor path:line: <value withheld: it holds a gate hit>",
				"option 4: rejected by ingest: fails_at is neither n/a nor path:line: <value withheld: it holds a gate hit>",
			]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["an absolute fails_at", "/src/cart.ts:4"],
		["a .. fails_at", "../cart.ts:4"],
		["a Windows drive fails_at", "C:/x/cart.ts:4"],
	])(
		"%s breaks the whole result",
		(_, failsAt) => {
			const r = crossRepo();
			const { status, env } = ingest(r, "scout", {
				options: [OPTION, { ...OPTION, n: 2, fails_at: failsAt }],
			});
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
		},
		TEST_TIMEOUT,
	);
});
