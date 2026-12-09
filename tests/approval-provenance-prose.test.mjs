// tests/approval-provenance-prose.test.mjs — the W3c Slice 1 prose, wired verbatim (the
// prose owner's wording, pinned exactly once): candidate-workflow.md says who may record
// an approval and what the sidecar's provenance holds, as its own paragraph right after
// the paragraph on which approved copy is the latest.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const WORKFLOW = "skills/_shared/briefs-and-approvals.md";

const P01 =
	"Approval records belong only to the session where the human actually answered: a lead or coordinator relays human decisions and never runs `odin approve record` on another agent's behalf. The sidecar records provenance from the latest human answer in that worktree within 15 minutes (option labels and question hashes only, never question or free-text content), or `provenance: null` with `provenance_note` when none is present.";

const BEFORE = "the copy, never the file's time, which git does not keep.";
const AFTER = "Before asking the developer to approve a later version, run";

const count = (text, piece) => text.split(piece).length - 1;

describe("W3c S1 approval provenance prose, verbatim", () => {
	it("candidate-workflow.md holds the paragraph once, between the latest-copy rule and the check step", () => {
		const text = read(WORKFLOW);
		expect(count(text, P01)).toBe(1);
		expect(text).toContain(`${BEFORE}\n\n${P01}\n\n${AFTER}`);
	});
});
