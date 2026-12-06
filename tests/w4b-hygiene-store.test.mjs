// tests/w4b-hygiene-store.test.mjs — slice W4b item C: a deep-review finding may sit in
// the one `## Hygiene` section (🔵 or 💭 only), and the review records its signal mode.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	initReviewStore,
	renderReview,
	validateFinding,
} from "../skills/_shared/store.mjs";

const FINDING = {
	kind: "dr",
	id: "Q1",
	lens: "Q",
	title: "wrong total",
	severity: "critical",
	status: "open",
	verify: "Verified",
	evidence: [{ path: "lib/x/a.ts", startLine: 10, quoted: ["const x = 1;"] }],
	why: "w",
	fix: "f",
};
const HYGIENE = {
	...FINDING,
	id: "Q2",
	title: "name drifts from the module convention",
	severity: "suggestion",
	section: "hygiene",
	fix: "rename it",
};

const errorsOf = (f) => validateFinding(f, new Map(), new Set());

describe("W4b C: hygiene findings validate to 🔵 or 💭 only", () => {
	it("accepts a hygiene finding at suggestion or discuss", () => {
		expect(errorsOf(HYGIENE)).toEqual([]);
		expect(errorsOf({ ...HYGIENE, severity: "discuss" })).toEqual([]);
	});

	it("rejects a hygiene finding at a blocking tier", () => {
		for (const severity of ["important", "critical"])
			expect(errorsOf({ ...HYGIENE, severity })).toEqual([
				"kind:dr hygiene finding must be suggestion or discuss",
			]);
	});

	it("rejects a section other than hygiene, and a section on an AR finding", () => {
		expect(errorsOf({ ...HYGIENE, section: "style" })).toEqual([
			"section must be hygiene (got: style)",
		]);
		const ar = errorsOf({ ...HYGIENE, kind: "ar" });
		expect(ar).toContain("section is only for kind:dr");
	});
});

describe("W4b C: renderReview puts hygiene findings in one section after the main ones", () => {
	const store = {
		schema: 1,
		target: "main..HEAD",
		review: { commit: "abc123", signal: "high" },
		findings: [FINDING, HYGIENE],
	};

	it("renders the hygiene finding under ## Hygiene, after the severity sections", () => {
		const out = renderReview(store);
		expect(out).toContain(
			[
				// The same spacing every severity section has (joined with blank lines).
				"## Hygiene",
				"",
				"",
				"",
				"### Q2 🔵 name drifts from the module convention",
				"",
				"**Where**",
				"`lib/x/a.ts:10`",
				"",
				"**Fix**",
				"rename it",
			].join("\n"),
		);
		expect(out.indexOf("## 🔴 Critical")).toBeLessThan(
			out.indexOf("## Hygiene"),
		);
		expect(out).not.toContain("## 🔵 Suggestions");
	});

	it("keeps trailing analysis sections after ## Hygiene", () => {
		const out = renderReview({
			...store,
			review: { ...store.review, sections: ["## Precedents\n\nnone"] },
		});
		expect(out.indexOf("## Hygiene")).toBeGreaterThan(0);
		expect(out.indexOf("## Hygiene")).toBeLessThan(
			out.indexOf("## Precedents"),
		);
	});

	it("records the signal mode in the frontmatter and the summary line", () => {
		const out = renderReview(store);
		expect(out).toContain("\nsignal: high\n");
		expect(out).toMatch(/^\*\*Commit:\*\* .* · \*\*Signal:\*\* `high`$/m);
	});

	it("leaves a store with no hygiene rows and no signal as it was", () => {
		const out = renderReview({
			...store,
			review: { commit: "abc123" },
			findings: [FINDING],
		});
		expect(out).not.toContain("## Hygiene");
		expect(out).not.toContain("signal");
		expect(out).not.toContain("Signal");
	});
});

describe("W4b C: init --review accepts only a known signal", () => {
	const fixture = () => {
		const dir = mkdtempSync(join(tmpdir(), "w4b-store-"));
		mkdirSync(join(dir, "reviews"));
		const artifact = join(dir, "reviews", "r.md");
		writeFileSync(artifact, "");
		return artifact;
	};

	it("stores signal high or normal", () => {
		for (const signal of ["high", "normal"])
			expect(() =>
				initReviewStore(fixture(), { target: "a..b", review: { signal } }),
			).not.toThrow();
	});

	it("rejects any other signal value", () => {
		expect(() =>
			initReviewStore(fixture(), {
				target: "a..b",
				review: { signal: "auto" },
			}),
		).toThrow("init --review: review.signal must be high or normal");
	});
});
