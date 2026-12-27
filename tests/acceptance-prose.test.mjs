// tests/acceptance-prose.test.mjs: the skill text that makes the acceptance record real:
// implement writes the build branch and runs `odin accept` on the answer it already asks
// for, in both lanes; validate reads the state; one shared section owns the rules.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCEPTANCE_STATES } from "../src/status-artifacts.ts";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

/** The text of the `## <title>` section of `text`. */
const section = (text, title) =>
	text.split(`\n## ${title}\n`)[1].split("\n## ")[0];

const implement = read("skills/implement/SKILL.md");

describe("the acceptance prose", () => {
	it("implement records the build branch in every lane, before any edit", () => {
		expect(section(implement, "1. Verify and Prepare")).toContain(
			"In every lane, write the branch the slice is built on as `build_branch: <branch>` in the slice file's frontmatter",
		);
	});

	it("implement runs odin accept on the existing answer, once per slice in fast", () => {
		expect(implement).toContain(
			"On that answer, with no further question, run `odin accept <slice-file> --commit <candidate_revision>`",
		);
		expect(implement).toContain("any result but `recorded` stops here.");
		expect(implement).toContain(
			"on that answer run `odin accept` once per covered slice, each with the accepted combined commit.",
		);
		expect(implement).toContain("run `odin accept` for each `void` slice.");
	});

	it("implement checks the proofs before the question, and asks about a gap only word for word", () => {
		const checkpoint = section(implement, "4. Human Checkpoint");
		const check = checkpoint.indexOf(
			"run `odin accept --check <slice-file> --commit <candidate_revision>`",
		);
		expect(check).toBeGreaterThan(-1);
		expect(check).toBeLessThan(
			checkpoint.indexOf("ask the human to accept this revision"),
		);
		expect(checkpoint).toContain(
			"a missing proof is your work, never a question for the human",
		);
		expect(checkpoint).toContain("ask the question in `data.question` word");
	});

	it("each place that has an acceptance asked names the check that prints its question", () => {
		expect(read("skills/_shared/candidate-workflow.md")).toContain(
			"In the normal lane, ask the question of `odin accept --check` on this\n   candidate;",
		);
		const once = "one call for each commit and the questions in one panel";
		expect(section(implement, "4. Human Checkpoint")).toContain(once);
		expect(
			section(
				read("skills/_shared/briefs-and-approvals.md"),
				"Slice Candidate Acceptance",
			).replaceAll("\n  ", " "),
		).toContain(`run \`odin accept --check\`, ${once}`);
	});

	it("implement names the review in the fix contract, as status reads it", () => {
		expect(implement).toContain("its first line `Review: <review-path>`");
	});

	it("the shared section explains every state status can show", () => {
		const rules = section(
			read("skills/_shared/briefs-and-approvals.md"),
			"Slice Candidate Acceptance",
		);
		for (const state of ACCEPTANCE_STATES)
			expect(rules).toContain(`\n- \`${state}\`: `);
		expect(rules).not.toContain("—");
	});

	it("validate lets a normal slice advance only when it shows accepted", () => {
		expect(read("skills/validate/SKILL.md")).toContain(
			"for a feature slice with a committed candidate, `odin status` must show it `accepted`, and `awaiting`, `void`, `broken` or no acceptance state all block",
		);
	});

	it.each(["implement", "validate"])(
		"%s keeps a flat brief and a snapshot out of the record",
		(skill) => {
			expect(read(`skills/${skill}/SKILL.md`)).toMatch(
				/flat brief or a frozen snapshot[^.]*`## Developer Context`[^.]*`odin accept` is not run/,
			);
		},
	);

	it("an acceptance from before the records is added from written evidence, or asked for", () => {
		expect(read("skills/validate/SKILL.md")).toContain(
			"run `odin accept <slice-file> --commit <accepted commit> --evidence <path:line>` without asking again; with no such evidence, ask.",
		);
		expect(
			section(
				read("skills/_shared/briefs-and-approvals.md"),
				"Slice Candidate Acceptance",
			),
		).toContain("The record then claims no human answer");
	});

	it("the preflight text states the union rule for earlier slices", () => {
		expect(
			section(
				read("skills/_shared/review-and-integration.md"),
				"Slice Preflight",
			),
		).toContain(
			"a slice is earlier when its file number is lower or when\na commit it was accepted at (`odin accept`) is `--base` or an ancestor of it",
		);
	});
});
