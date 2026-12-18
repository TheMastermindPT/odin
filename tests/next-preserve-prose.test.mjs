// tests/next-preserve-prose.test.mjs: the rules on `odin next` and `odin preserve` whose
// loss would let an agent pass a human stop or delete a file nobody was shown.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The file's text with every run of whitespace as one space. */
const flat = (rel) =>
	readFileSync(join(ROOT, rel), "utf8").replace(/\s+/g, " ");

/** Section `heading` of odin-commands.md, up to the next one. */
const section = (heading) => {
	const text = flat("skills/_shared/odin-commands.md");
	const at = text.indexOf(`## ${heading} `);
	expect(at, `no section ${heading}`).toBeGreaterThan(-1);
	const end = text.indexOf(" ## ", at + 3);
	return text.slice(at, end === -1 ? undefined : end);
};

describe("odin next in the skills", () => {
	it("says who acts at each exit code, and that exit 1 is never permission", () => {
		const text = section("Next Step");
		expect(text).toContain("**Exit 0:** the work can go on.");
		expect(text).toContain("**Exit 1:** a person acts.");
		expect(text).toContain(
			"It is never permission to go on, and an agent never accepts, approves or decides in the developer's place to clear it.",
		);
		expect(text).toContain("**Exit 2:** it cannot tell.");
	});

	it("stops on a step that repeats after it succeeded", () => {
		expect(section("Next Step")).toContain(
			"stop and report it (**odin Problems**); do not repeat the step.",
		);
	});

	it("is named in the core contract with its stop", () => {
		expect(flat("skills/_shared/candidate-workflow.md")).toContain(
			"Run `odin next`: exit 1 is a stop for the developer, never permission.",
		);
	});

	it("is checked against a handoff when work resumes", () => {
		expect(flat("skills/resume-handoff/SKILL.md")).toContain(
			"When it names another step than the handoff, show both in Step 3 and let the developer choose",
		);
	});
});

describe("odin preserve in the skills", () => {
	it("shows the skipped files before the removal, since the removal deletes them", () => {
		const text = section("Removing A Worktree");
		expect(text).toContain(
			"is not copied, and the removal deletes it. 3. Once the developer agrees, run it again with `--remove`",
		);
	});

	it("never falls back to git worktree remove", () => {
		expect(section("Removing A Worktree")).toContain(
			"never fall back to `git worktree remove` or a forced delete.",
		);
	});

	it("is run without --remove before /odin:pr asks to clean up", () => {
		const text = flat("skills/pr/SKILL.md");
		expect(text).toContain(
			"Before you ask, when the plan has an `odin preserve` line, run that line without `--remove`",
		);
		expect(text).toContain(
			"the question also lists every `data.skipped` file of that run",
		);
	});
});

describe("odin reprove-red's slice flags in the skills", () => {
	it("names the slice for stacked slices and never drops the flag on a refusal", () => {
		const text = section("Re-proof Links And Follow-Up Runs");
		expect(text).toContain(
			"`odin reprove-red --slice-file <path> <preflight line>`",
		);
		expect(text).toContain("never drop the flag to get past it.");
	});
});
