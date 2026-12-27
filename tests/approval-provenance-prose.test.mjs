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
	"An approval is recorded only on the developer's yes to a question that Odin printed for this very file: never on a yes that somebody relays or remembers, nor on one to a question in your own words. It counts from a window in any worktree of the repository, so a lead may ask, and through `odin run --answer-to`. Without one `odin approve record` refuses (`ask`, exit 1) and prints the question in `data.question` (**The Question That Records**). The sidecar keeps where the yes came from (option labels and question hashes only, never question or free-text content). A record from before this rule, with `provenance: null` or with an answer to something else, stays valid: ask nothing again for it.";

const BEFORE = "the copy, never the file's time, which git does not keep.";
const AFTER = "Before asking the developer to approve a later version, run";

const count = (text, piece) => text.split(piece).length - 1;

describe("W3c S1 approval provenance prose, verbatim", () => {
	it("candidate-workflow.md holds the paragraph once, between the latest-copy rule and the check step", () => {
		const text = read(WORKFLOW);
		expect(count(text, P01)).toBe(1);
		expect(text).toContain(`${BEFORE}\n\n${P01}\n\n${AFTER}`);
	});

	it("the section on the question says that only Odin's own records, and how it is asked", () => {
		const section = read(WORKFLOW)
			.split("\n## The Question That Records\n")[1]
			.split("\n## ")[0]
			.replaceAll("\n", " ");
		for (const piece of [
			"Only a question that Odin prints records an approval or an acceptance.",
			"Never write one yourself: no answer to it is recorded.",
			"`odin approve check <intent.md> <slice file> --slice <slice-id> --build`",
			"`odin accept --check <slice file> <slice file> --commit <sha>`",
			"Ask it as it is given: its header, which is its id, and its options in their order with their numbers.",
			"A translated option without its number does not count.",
			"Record right after the yes, before you ask anything else, and put no question of your own with `Request changes` in that panel.",
			"A yes counts for a day, until a later no or a change of what it covers.",
			"ask the same question again and say that an option has to be picked.",
		])
			expect(count(section, piece), piece).toBe(1);
	});

	it.each(["design", "implement", "revise"])(
		"%s sends to that section where it asks",
		(skill) => {
			expect(read(`skills/${skill}/SKILL.md`)).toContain(
				"**The Question That Records**",
			);
		},
	);
});
