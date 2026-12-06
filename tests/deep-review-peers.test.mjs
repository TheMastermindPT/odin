// tests/deep-review-peers.test.mjs — deep-review runs the Peer-Mirror agent
// (peer-comparator) only when asked with `peers=on`: its findings did not survive
// verification in measured use (0 of 32), so it is off by default.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deepReviewRef, pointerTo } from "./helpers/deep-review-refs.mjs";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\s+/g,
		" ",
	);
const skill = read("skills/deep-review/SKILL.md");
const gated = read("skills/deep-review/references/gated-prompts.md");
// W4-T1 A: the token, the dispatch line and the flag moved verbatim to references.
const flat = (text) => text.replace(/\s+/g, " ");
const scope = flat(deepReviewRef("scope-and-lanes.md"));

describe("deep-review peer-mirror gate", () => {
	it("documents peers=on as an argument", () => {
		expect(skill).toMatch(/argument-hint: "[^"]*\[peers=on\]"/);
		expect(skill).toMatch(pointerTo("scope-and-lanes.md", "Argument tokens"));
		expect(scope).toContain("An optional `peers=on` token");
	});

	it("dispatches peer-comparator only with peers=on", () => {
		// W4-T1 A: the dispatch line moved to gated-prompts; the Important Notes
		// role line that restated the gate was cut.
		expect(skill).toMatch(pointerTo("gated-prompts.md", "Wave-1 gated agents"));
		expect(gated).toContain(
			"**Agent — Peer-Mirror** (only when `peers=on` was passed and `len(PeerPairs) > 0`)",
		);
		expect(gated).toContain(
			"gate: `peers=on` and `len(PeerPairs) > 0`, off by default",
		);
		for (const text of [skill, gated])
			expect(text).not.toMatch(
				/Peer-Mirror\*\* \(only when `len\(PeerPairs\) > 0`\)/,
			);
	});

	it("records that the peer check was off", () => {
		expect(skill).toMatch(
			pointerTo("scope-and-lanes.md", "Derived scope flags"),
		);
		expect(scope).toContain(
			"record `peer-mirror: off (default; peers=on runs it)`",
		);
	});
});
