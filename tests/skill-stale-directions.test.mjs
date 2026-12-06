// tests/skill-stale-directions.test.mjs: W4-T2 T5. A reference or template file is
// read on its own, so "above", "below" or "inline in SKILL.md" in it can only be
// trusted when it points inside that same file. staleDirections() looks for the
// known bad shapes; this check is the inverse: every such word in the references
// and templates of the three skills W4-T2 split is flagged unless an allow-list
// entry for that file covers it. Each entry is a phrase checked by hand to point
// inside its own file (or to be a comparison, like "above 0"), and each entry must
// still be found, so the list cannot go stale.

import { describe, expect, it } from "vitest";
import { skillCorpus } from "./helpers/skill-refs.mjs";

const DIRECTION = /\b(?:above|below)\b|inline in `?SKILL\.md/gi;

const ALLOWED = {
	"architectural-review": {
		"references/likec4-model.md": ["not shown verbatim below"],
		"references/drift-fingerprints.md": ["fallback documented below"],
		"references/triage-and-store.md": ["like Falsified below"],
		// a comparison, not a direction
		"references/synthesis-and-plan.md": ["top the list above any single"],
		"references/wave2-lenses.md": ["tables above latency threshold"],
		"references/tool-ingestion.md": [
			"per the root-scan rule above",
			"same build-output `--exclude` as above",
			"per the Ground Truth Fold below",
			"the Generate path below",
			"degradation checkpoint below",
			"run-stryker offer below",
			"header is above 0",
			"Per line above",
			"each entry below",
			"cycle ground truth above",
		],
		"templates/architecture-review.md": [
			"as date: above",
			"the findings below cite",
			"the layers below are",
			"store-managed region below",
			"into) a theme below",
			"followed by the fields below",
			"when any is above 0",
			"the findings above intentionally",
		],
	},
	research: { "templates/research.md": ["as `date:` above"] },
	discover: { "templates/frd.md": ["as `date:` above"] },
};

/** Every direction word in one skill's references and templates that no
    allow-list entry covers, and every allow-list entry never used. */
function unlistedDirections(skill, allowed) {
	const unlisted = [];
	const used = new Set();
	for (const { file, text } of skillCorpus(skill, { templates: true })) {
		if (file === "SKILL.md") continue;
		const entries = allowed[file] ?? [];
		text.split(/\r?\n/).forEach((line, i) => {
			for (const m of line.matchAll(DIRECTION)) {
				const entry = entries.find((e) => {
					let at = line.indexOf(e);
					while (at !== -1) {
						if (at <= m.index && m.index < at + e.length) return true;
						at = line.indexOf(e, at + 1);
					}
					return false;
				});
				if (entry) used.add(`${file}: ${entry}`);
				else unlisted.push(`${file}:${i + 1}: ${m[0]}`);
			}
		});
	}
	const unused = Object.entries(allowed).flatMap(([file, entries]) =>
		entries.map((e) => `${file}: ${e}`).filter((key) => !used.has(key)),
	);
	return { unlisted, unused };
}

describe("references and templates point only inside their own file (W4-T2 T5)", () => {
	it.each(Object.keys(ALLOWED))("%s", (skill) => {
		expect(unlistedDirections(skill, ALLOWED[skill])).toEqual({
			unlisted: [],
			unused: [],
		});
	});

	it("flags a direction word no entry covers, and an entry never used", () => {
		const report = unlistedDirections("research", {
			"templates/research.md": ["no such phrase above"],
		});
		expect(report.unlisted).toEqual([
			expect.stringMatching(/^templates\/research\.md:\d+: above$/),
		]);
		expect(report.unused).toEqual([
			"templates/research.md: no such phrase above",
		]);
	});
});
