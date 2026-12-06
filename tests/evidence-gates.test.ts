// evidence-gates.test.ts — the Evidence Card's gate folds in-process (src/evidence-gates.ts,
// src/evidence-card.ts): the reprove-red gate under --reprove, which a doubtful slice
// preflight can never let pass, the checks gate, and the verdict and first line.

import { describe, expect, it } from "vitest";
import { buildCard, renderCard, verdictOf } from "../src/evidence-card.ts";
import type { Danger } from "../src/evidence-danger.ts";
import {
	checksGate,
	type ReproveRunner,
	reproveGate,
	type SliceProof,
} from "../src/evidence-gates.ts";
import type { Range } from "../src/evidence-range.ts";
import { type Gate, outcome, PASSED } from "../src/evidence-types.ts";

const proof = (calls: string[], doubtful = false): SliceProof => ({
	file: ".odin/artifacts/features/a/slices/01-s1.md",
	id: "s1",
	base: "b",
	candidate: "c",
	commits: ["c"],
	preflight: "passed",
	outcome: PASSED,
	calls,
	doubtful,
});

const PRE: Gate = { name: "preflight", ...PASSED, detail: null };

const TWO_WAY: Danger = { door: "two-way", paths: [] };
const UNKNOWN: Danger = { door: "unknown", why: "w", paths: [] };

describe("reproveGate", () => {
	it("runs every reprove and reprove-pin line of each slice and keeps the worst", () => {
		const seen: string[] = [];
		const run: ReproveRunner = (line) => {
			seen.push(line);
			return line.includes("pin") ? outcome("failed", "green at base") : PASSED;
		};
		const gate = reproveGate(
			PRE,
			[proof(["--commit c red"]), proof(["--expect green pin"])],
			true,
			run,
		);
		expect(seen).toEqual(["--commit c red", "--expect green pin"]);
		expect(gate).toMatchObject({
			state: "failed",
			why: "green at base",
			detail: "2 call(s)",
		});
	});

	it("is never passed when a slice preflight was broken or left lines unchecked", () => {
		const gate = reproveGate(
			PRE,
			[proof(["x"]), proof([], true)],
			true,
			() => PASSED,
		);
		expect(gate.state).toBe("uncertain");
	});

	it("is broken, not not-run, when the preflight gate broke before any slice", () => {
		const broken = { ...PRE, ...outcome("broken", "git ls-tree failed: x") };
		expect(reproveGate(broken, [], true, () => PASSED)).toMatchObject({
			state: "broken",
			why: "git ls-tree failed: x",
		});
	});

	it("is broken when a slice preflight broke, apart from an unchecked slice", () => {
		const brokenSlice: SliceProof = {
			...proof([], true),
			outcome: outcome("broken", "no slice id"),
			preflight: "broken (no slice id)",
		};
		expect(
			reproveGate(PRE, [proof(["x"]), brokenSlice], true, () => PASSED),
		).toMatchObject({ state: "broken", why: "a slice preflight was broken" });
		expect(
			reproveGate(PRE, [proof(["x"]), proof([], true)], true, () => PASSED),
		).toMatchObject({
			state: "uncertain",
			why: "a slice was unmatched or its preflight left lines unchecked",
		});
	});

	it("is not run without --reprove, or with no slice or no line", () => {
		const never: ReproveRunner = () => {
			throw new Error("ran");
		};
		expect(reproveGate(PRE, [proof(["x"])], false, never)).toMatchObject({
			state: "not run",
			why: "pass --reprove, or see CI",
		});
		const noSlices = { ...PRE, ...outcome("not run", "no feature") };
		expect(reproveGate(noSlices, [], true, never).why).toBe("no feature");
		expect(reproveGate(PRE, [proof([])], true, never)).toMatchObject({
			state: "not run",
			why: "no reprove lines in the matched slices",
		});
	});
});

describe("checks gate, verdict and first line", () => {
	it("maps --checks-passed and folds the verdict by the worst state", () => {
		expect(checksGate(true).state).toBe("passed");
		expect(checksGate(false).state).toBe("failed");
		expect(checksGate(undefined)).toMatchObject({
			state: "not run",
			why: "CI",
		});
		const g = (state: Gate["state"]): Gate => ({
			name: state,
			...outcome(state),
			detail: null,
		});
		expect(verdictOf([g("passed")], TWO_WAY)).toBe("acceptable");
		expect(verdictOf([g("passed"), g("stale")], TWO_WAY)).toBe("uncertain");
		expect(verdictOf([g("uncertain"), g("broken")], TWO_WAY)).toBe(
			"changes-required",
		);
	});

	it("an unknown door makes an acceptable verdict uncertain, never lowering changes-required", () => {
		const g = (state: Gate["state"]): Gate => ({
			name: state,
			...outcome(state),
			detail: null,
		});
		expect(verdictOf([g("passed")], UNKNOWN)).toBe("uncertain");
		expect(verdictOf([g("failed")], UNKNOWN)).toBe("changes-required");
		expect(verdictOf([g("passed")], { door: "one-way", paths: [] })).toBe(
			"acceptable",
		);
	});

	it("M2: a one-way door whose surface went unseen makes acceptable uncertain, never lowering changes-required", () => {
		const g = (state: Gate["state"]): Gate => ({
			name: state,
			...outcome(state),
			detail: null,
		});
		const unseen = {
			door: "one-way" as const,
			why: "package.json is not valid JSON",
			paths: [{ path: "package.json", kinds: ["dependency manifest"] }],
		};
		expect(verdictOf([g("passed")], unseen)).toBe("uncertain");
		expect(verdictOf([g("failed")], unseen)).toBe("changes-required");
	});

	it("renders an unknown door on the first line and with its why in the details", () => {
		const card = buildCard({
			range: { base: "b", head: "h", mergeBase: "m" } as Range,
			feature: null,
			gates: [{ name: "g", ...outcome("passed"), detail: null }],
			slices: [],
			danger: {
				door: "unknown",
				why: "odin surface failed: line one\nline two",
				paths: [{ path: "src/a.ts", kinds: ["public api added"] }],
			},
			blast: {
				files: ["a"],
				modules: ["."],
				areas: ["."],
				ripple: { status: "ok", misses: [] },
			},
		});
		expect(card.verdict).toBe("uncertain");
		expect(card.line).toBe("⚠️ 1 gate passed · unknown door · 1 file in 1 area");
		const markdown = renderCard(card);
		expect(markdown).toContain(
			"- danger: unknown door: odin surface failed: line one line two\n  - `src/a.ts`: public api added",
		);
	});

	it("counts every state once on the first line, the door and the spread after", () => {
		const range = { base: "b", head: "h", mergeBase: "m" } as Range;
		const gates: Gate[] = ["passed", "passed", "failed", "not run"].map(
			(state, i) => ({
				name: `g${i}`,
				...outcome(state as Gate["state"]),
				detail: null,
			}),
		);
		const card = buildCard({
			range,
			feature: null,
			gates,
			slices: [],
			danger: { door: "two-way", paths: [] },
			blast: {
				files: ["a", "b"],
				modules: ["."],
				areas: ["."],
				ripple: { status: "ok", misses: [] },
			},
		});
		expect(card.line).toBe(
			"❌ 2 gates passed · 1 failed · 1 not run · two-way door · 2 files in 1 area",
		);
	});

	it("no newline or control character breaks a gate row, whatever the gate says", () => {
		const gates: Gate[] = ["failed", "uncertain", "broken"].map((state, i) => ({
			name: `g${i}`,
			...outcome(
				state as Gate["state"],
				"line one\nline two\r\nthree\tfour\u0007",
			),
			detail: "a\nb\rc",
		}));
		const markdown = renderCard(
			buildCard({
				range: { base: "b", head: "h", mergeBase: "m" } as Range,
				feature: null,
				gates,
				slices: [],
				danger: { door: "two-way", paths: [] },
				blast: {
					files: ["a"],
					modules: ["."],
					areas: ["."],
					ripple: { status: "ok", misses: [] },
				},
			}),
		);
		const rows = markdown.split("\n").filter((l) => /^\| g\d/.test(l));
		expect(rows).toHaveLength(3);
		for (const row of rows) {
			expect(row).toMatch(/^\| g\d \| \S.* \| a b c \|$/);
			expect(row).not.toMatch(/\p{Cc}/u);
		}
		expect(rows[0]).toBe(
			"| g0 | failed (line one line two three four ) | a b c |",
		);
	});

	it("says 1 gate, never 1 gates, on the first line", () => {
		const lineOf = (states: Gate["state"][]) =>
			buildCard({
				range: { base: "b", head: "h", mergeBase: "m" } as Range,
				feature: null,
				gates: states.map((state, i) => ({
					name: `g${i}`,
					...outcome(state),
					detail: null,
				})),
				slices: [],
				danger: { door: "two-way", paths: [] },
				blast: {
					files: ["a"],
					modules: ["."],
					areas: ["."],
					ripple: { status: "ok", misses: [] },
				},
			}).line;
		expect(lineOf(["passed"])).toBe(
			"✅ 1 gate passed · two-way door · 1 file in 1 area",
		);
		expect(lineOf(["passed", "passed"])).toBe(
			"✅ 2 gates passed · two-way door · 1 file in 1 area",
		);
		expect(lineOf(["failed"])).toBe(
			"❌ 1 gate failed · two-way door · 1 file in 1 area",
		);
	});
});
