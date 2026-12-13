// tests/feature-layout-skills.test.mjs — the skills create and use the per-slice feature
// layout and the `odin` CLI (docs/design/w1-cli-and-slices.md sections 1, 3 and 5), while
// flat `.odin/artifacts/designs/*.md` briefs keep their instructions. These inspect the
// instructions, not runtime agent compliance.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pointerTo } from "./helpers/deep-review-refs.mjs";

// "Joined text": every run of whitespace as one space, so wrapped phrases match.
const read = (path) =>
	readFileSync(new URL(`../skills/${path}`, import.meta.url), "utf8").replace(
		/\s+/g,
		" ",
	);
const workflow = () => read("_shared/candidate-workflow.md");
const briefs = () => read("_shared/briefs-and-approvals.md");
const reviewRef = () => read("_shared/review-and-integration.md");
const implement = () => read("implement/SKILL.md");
const design = () => read("design/SKILL.md");

describe("feature layout", () => {
	it("the shared workflow names the feature folder, its files and their contents", () => {
		const text = briefs();
		for (const phrase of [
			"`.odin/artifacts/features/<slug>/`",
			"`intent.md` is the brief (outcome, scenarios, non-goals, constraints, decisions, verification obligations, `## Deferred Work`)",
			"`slices/<NN>-<id>.md`",
			"`### Test Contract: <id>`, Expected red, write-set",
			"`## Developer Context` and `## TDD Evidence (implement)`",
			"A feature slice's contract identity is its slice file's `content_hash` plus `intent.md`'s.",
			"`.odin/evidence/features/<slug>/intent/`",
			"`.odin/evidence/features/<slug>/slices/<NN>-<id>/`",
		]) {
			expect(text).toContain(phrase);
		}
	});

	it("mechanism-options runs of a feature slice go to that slice's evidence folder; only a flat brief keeps the flat folder", () => {
		const text = read("_shared/dimension-sweep-and-checkpoint.md");
		expect
			.soft(text)
			.toContain(
				"for a feature slice (`.odin/artifacts/features/<slug>/slices/<NN>-<id>.md`), `.odin/evidence/features/<slug>/slices/<NN>-<id>/mechanism-options-<n>.md`",
			);
		expect
			.soft(text)
			.toContain(
				"for a flat design brief, `.odin/evidence/<design-slug>_<topic>/mechanism-options-<slice-id>-<n>.md`",
			);
		expect
			.soft(text)
			.not.toContain(
				"Write the packet and the raw rows to `.odin/evidence/<design-slug>_<topic>/",
			);
	});

	it("a feature design's approach check goes to the feature's intent evidence folder", () => {
		const text = read("_shared/dimension-sweep-and-checkpoint.md");
		expect
			.soft(text)
			.toContain(
				"for a feature, `.odin/evidence/features/<slug>/intent/approach-check.md`",
			);
		expect
			.soft(text)
			.toContain(
				"for a flat design brief, `.odin/evidence/<design-slug>_<topic>/approach-check.md`",
			);
	});

	it("design writes intent.md and one slice file, detailing only the next slice", () => {
		const text = design();
		expect(text).toContain("`.odin/artifacts/features/<slug>_<topic>/`");
		expect(text).toMatch(
			/write `intent\.md` and one slice file, `slices\/<NN>-<slice_id>\.md`, for the next executable slice/,
		);
		expect(text).toMatch(
			/stays under Deferred Work in `intent\.md` until then/,
		);
	});

	it("plan, revise and validate follow the layout", () => {
		expect(read("plan/SKILL.md")).toContain(
			"write its `plan.md` in the feature folder",
		);
		expect(read("revise/SKILL.md")).toContain(
			"Never rename or renumber an approved slice file",
		);
		expect(read("validate/SKILL.md")).toContain(
			"each slice in scope is audited against its own slice file",
		);
		// W4-T1 A: deep-review's argument tokens moved verbatim to scope-and-lanes.md.
		expect(read("deep-review/SKILL.md")).toMatch(
			pointerTo("scope-and-lanes.md", "Argument tokens"),
		);
		expect(read("deep-review/references/scope-and-lanes.md")).toContain(
			"for a feature its `intent.md`, which holds the Decisions",
		);
	});
});

describe("odin commands in the prose", () => {
	it("approvals go through odin approve in every skill that records or checks one", () => {
		expect(briefs()).toContain(
			"`odin approve record <artifact> [--slice <id>]...`",
		);
		expect(briefs()).toContain("`odin approve check <artifact>`");
		expect(design()).toContain(
			"`odin approve record <design-path> --slice <slice-id>`",
		);
		expect(implement()).toContain("`odin approve check <artifact>`");
		expect(read("revise/SKILL.md")).toContain(
			"`odin approve record <absolute-artifact-path> [--slice <id>]...`",
		);
		for (const path of [
			"_shared/candidate-workflow.md",
			"_shared/briefs-and-approvals.md",
			"design/SKILL.md",
			"implement/SKILL.md",
			"revise/SKILL.md",
		]) {
			expect(read(path)).not.toMatch(/approval\.mjs"? (?:record|check)/);
		}
	});

	it("keeps the approve decisions and their meaning", () => {
		const text = briefs();
		expect(text).toMatch(/`keep` \(exit 0\) means the approval holds/);
		expect(text).toMatch(
			/`ask` \(exit 1\) lists each change in `data\.changes`/,
		);
		expect(text).toMatch(/`invalid` \(exit 1\) lists validation errors/);
		expect(text).toContain("A broken call (exit 2) is never a keep.");
	});

	it("runs odin preflight with its verdicts, and odin packet as the review packet", () => {
		const text = reviewRef();
		expect(text).toContain(
			"`odin preflight --slice-file <slice file> --base <base> --candidate <candidate> [--evidence <log>]...`",
		);
		for (const verdict of [
			"acceptable",
			"uncertain",
			"changes-required",
			"broken",
		])
			expect(text).toContain(`\`${verdict}\``);
		expect(text).toContain(
			"`odin packet --mode <intent|candidate> --slice-file <slice file>",
		);
		expect(text).toContain(
			"`data.rendered`, verbatim, is the `review_packet`: the bindings above under the same names",
		);
		expect(text).toContain("[--evidence <path>]... [--out <path>]`");
		expect(text).toContain(
			"a large one goes as its `--out` file (`artifact-review-dispatch.md`, section 1)",
		);
		expect(text).toContain(
			"Record `data.packet_bytes` and `data.packet_sha256` with the review evidence.",
		);
		expect(text).toContain(
			"Never pass an earlier review report as `--evidence`",
		);
		expect(read("_shared/artifact-review-dispatch.md")).toMatch(
			/For a feature slice, that string is the `odin packet` output/,
		);
		expect(implement()).toContain("`odin preflight`");
		expect(implement()).toContain("`odin packet --mode candidate`");
		expect(design()).toContain(
			"`odin packet --mode intent --slice-file <slice file>`",
		);
	});

	it("the builder reads odin packet --mode build before its first edit", () => {
		expect(reviewRef()).toContain(
			"The command has three modes, `build|intent|candidate`",
		);
		expect(reviewRef()).toContain(
			"the builder reads `odin packet --mode build --slice-file <slice file>` before its first edit",
		);
		const text = implement();
		const section = text.slice(text.indexOf("## 2."), text.indexOf("## 3."));
		const packet = section.indexOf(
			"`odin packet --mode build --slice-file <slice file>`",
		);
		const firstRed = section.indexOf("Follow the shared test contract");
		expect(packet).toBeGreaterThan(-1);
		expect(packet).toBeLessThan(firstRed);
		expect(section).toContain(
			"read its write-set, the rules and standing decisions that apply, the local checks and the known impact",
		);
	});

	it("the fast lane records both feature files with odin approve record", () => {
		const text = implement();
		expect(text).toContain(
			"on approval, record both files, each its own call: `odin approve record <intent.md>` and `odin approve record <slice file> --slice <slice-id>`",
		);
		expect(text).not.toContain("save the approved copy on approval");
		expect(read("validate/SKILL.md")).toMatch(
			/reads: plans: \{\} designs: \{\} features: \{\}/,
		);
	});

	it("checks contract 1 and treats exit 2 or status broken as a broken gate", () => {
		const text = workflow();
		expect(text).toContain("bare `odin <command>`");
		expect(text).toContain("Check its `contract` is `1`");
		expect(text).toContain(
			'exit 2 or `status: "broken"` is a broken gate, never a pass',
		);
	});

	it("validate re-proves red with odin reprove-red, which takes preflight's lines unchanged", () => {
		const flat = (text) => text.replace(/\s+/g, " ");
		expect(flat(workflow())).toContain(
			"`odin reprove-red` re-proves a slice's red and takes a `data.reprove` line of `odin preflight` unchanged; its `uncertain` verdict is never proof",
		);
		// W3a: --repeat, the flaky-red check.
		expect(flat(workflow())).toContain(
			"`--repeat <n>` (1 to 5, placed before the line) runs it n times, each in a fresh scratch copy; a test red in some runs only is `flaky`, never proof either.",
		);
		const validate = flat(read("validate/SKILL.md"));
		expect(validate).toContain("run `odin reprove-red --commit <slice-commit>");
		expect(validate).toContain(
			"Run each one as `odin reprove-red --repeat 2 <preflight line>` by default: `--repeat` goes first, so it stays ahead of `--`",
		);
		expect(validate).not.toContain("skills/_shared/reprove-red.mjs");
	});
});

describe("check order", () => {
	it("implement runs the checks and preflight before the packet and the reviewers", () => {
		const text = implement();
		const section = text.slice(text.indexOf("## 3."), text.indexOf("## 4."));
		const checks = section.indexOf("Run the repository's deterministic checks");
		const packet = section.indexOf("`odin packet --mode candidate`");
		const dispatch = section.indexOf("Dispatch the reviewers");
		expect(checks).toBeGreaterThan(-1);
		expect(checks).toBeLessThan(packet);
		expect(packet).toBeLessThan(dispatch);
		expect(section).toMatch(
			/A `changes-required` or `broken` preflight, or a failing check, stops here/,
		);
	});

	it("the shared loop stops before reviewers on changes-required or broken", () => {
		const text = workflow();
		expect(text).toMatch(
			/Run the deterministic checks and the preflight \(\*\*Lanes\*\*\) first; a `changes-required` or `broken` preflight stops here\. Then build the review packet/,
		);
		expect(text).toContain("both stop before any reviewer is dispatched");
	});
});

describe("flat briefs keep working", () => {
	it("keeps the flat brief path, the helper preflight and the field-list packet", () => {
		const briefsText = briefs();
		const reviewText = reviewRef();
		expect(briefsText).toContain("`.odin/artifacts/designs/<name>.md`");
		expect(briefsText).toContain("keeps working exactly as before");
		expect(reviewText).toContain(
			'`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/slice-preflight.mjs" --artifact <brief> --slice <slice-id>',
		);
		expect(reviewText).toContain("A flat brief keeps the field list above.");
		expect(briefsText).toContain(
			"`.odin/evidence/<artifact-stem>/approved-<content_hash>.md`",
		);
		expect(implement()).toContain("`--artifact <design> --slice fix<N>`");
		expect(design()).toContain(
			"Revising an existing flat brief, `.odin/artifacts/designs/<slug>_<topic>.md`, keeps that file.",
		);
	});
});
