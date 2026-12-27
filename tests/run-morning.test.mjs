// tests/run-morning.test.mjs: the words of a question after a night (src/run-morning.ts):
// short, but nothing that is missing is left out.

import { describe, expect, it } from "vitest";
import { morningQuestion } from "../src/run-morning.ts";

const ROLES = "slice-verifier, artifact-code-reviewer";
const result = (decision) =>
	morningQuestion({
		...{ label: "alpha s1", state: "accept-owed", isResult: true },
		decision,
	});
const contract = (contracts, state = "approve") =>
	morningQuestion({
		...{ label: "alpha s2", state, isResult: false, contracts },
		decision: "the developer approves x.md; then odin approve record x.md",
	});
const sliceOf = (...said) =>
	[
		"### Test Contract: s2-v1\n",
		...said.map((one, i) => `- **Behavior B${i + 1}**: ${one}`),
	].join("\n");

describe("the question about a result", () => {
	const clean = (counts, since = "") =>
		result(
			`the developer accepts s1 at 1234567, then odin accept: ${ROLES} reported 0 blockers at 1234567, with ${counts}${since}`,
		);

	it("says that nothing is missing without how that is known", () => {
		expect(clean("0 concerns and 0 suggestions")).toBe(
			"alpha s1: do you accept the result? Its proofs are complete, and its reviews found no problem.",
		);
	});

	it("says what the reviews found, and what none of them read", () => {
		expect(clean("1 concern and 0 suggestions")).toContain(
			"no blocker, but 1 concern.",
		);
		expect(clean("0 concerns and 1 suggestion")).toContain(
			"no blocker, but 1 suggestion.",
		);
		expect(clean("2 concerns and 3 suggestions")).toContain(
			"no blocker, but 2 concerns and 3 suggestions.",
		);
		expect(
			clean(
				"0 concerns and 0 suggestions",
				"; no reviewer read what changed since: src/a.mjs",
			),
		).toMatch(/ But no reviewer read what changed since: src\/a\.mjs\.$/);
	});

	it("keeps the words of any other state", () => {
		expect(
			result("the review of s1 is not clean on record: x, then odin accept"),
		).toBe(
			"alpha s1: do you accept the result? (the review of s1 is not clean on record: x)",
		);
	});
});

describe("the question about a contract", () => {
	it("lists what it promises, a short line each", () => {
		const text = sliceOf("The sum rounds down.", `Long ${"word ".repeat(60)}`);
		const lines = contract({ "/r/02-s2.md": text }).split("\n");
		expect(lines.slice(0, 3)).toEqual([
			"alpha s2: do you approve this contract?",
			"It promises:",
			"- The sum rounds down.",
		]);
		expect(lines[3]).toMatch(/^- Long .*word…$/);
		expect(lines[3].length).toBeLessThan(150);
	});

	it("names each file when a yes covers several, and one without a behavior", () => {
		const asked = contract(
			{ "/r/intent.md": "# Alpha\n", "/r/01-s1.md": sliceOf("It adds.") },
			"re-approve",
		);
		expect(asked).toBe(
			"alpha s2: it changed after you approved it. Do you approve it as it is now?\nintent.md names no behavior.\n01-s1.md promises:\n- It adds.",
		);
	});

	it("leaves every other question as it is", () => {
		expect(contract({ "/r/a.md": sliceOf("x") }, "draft")).toBe(null);
		expect(contract(undefined)).toBe(null);
	});
});
