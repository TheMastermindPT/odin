// tests/already-rejected-prose.test.mjs — the prose around `odin packet`'s Already
// rejected section: the author records which mechanism option was chosen, and the three
// reviewers read the section only after forming their own hypotheses. The wording is the
// Tech Lead's, wired verbatim.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const CHOSEN_RULE =
	"Once the developer picks a mechanism, append two lines to that file. First `chosen: OPTION <n>` when the mechanism picked is one of the rows, the author's own included, or `chosen: author` when it is none of them. Then write what the run changed, as `outcome: kept`, `outcome: improved: <what the scout brought>`, `outcome: switched` (the author's mechanism was dropped) or `outcome: first choice` (`author before: none`). An option that is the author's own mechanism is `kept` or `improved`, never `switched`, and still gets `chosen: OPTION <n>`: with `chosen: author` every row reads as rejected, the mechanism in use too. `odin packet` surfaces the unchosen rows as already-rejected memory for future slices touching their `fails at:` paths.";

const REVIEWER_RULE =
	"Read the packet's `Already rejected` section only after forming your hypotheses: treat a `current` entry as settled unless you have new evidence that its reason no longer holds (state what is new), and treat a `possibly stale` entry as context only.";

describe("the Already rejected prose", () => {
	it("Mechanism Options item 7 tells the author to append the `chosen:` line", () => {
		expect(read("skills/_shared/dimension-sweep-and-checkpoint.md")).toContain(
			`\n   never overwrites an earlier one. ${CHOSEN_RULE}\n`,
		);
	});

	it.each([
		"agents/artifact-code-reviewer.md",
		"agents/artifact-coverage-reviewer.md",
		"agents/slice-verifier.md",
	])("%s reads the section after its own hypotheses", (path) => {
		expect(read(path)).toMatch(
			new RegExp(
				`^Your findings come from your own [^\\n]*stay outside what you read\\. ${REVIEWER_RULE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
				"m",
			),
		);
	});
});
