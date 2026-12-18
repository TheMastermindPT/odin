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
	it.each([
		["exit 0 goes on", "**Exit 0:** the work can go on."],
		[
			"exit 1 shows the question, asks and stops",
			"**Exit 1:** a person acts. `next` is `none (<what to decide>)`: show it with `data.reason`, ask, and stop.",
		],
		[
			"exit 1 is never permission",
			"It is never permission to go on, and an agent never accepts, approves or decides in the developer's place to clear it.",
		],
		[
			"exit 2 is never guessed past",
			"**Exit 2:** it cannot tell. Show the diagnostics; `next` says what to settle. Never pick a step yourself instead.",
		],
		[
			"a step that repeats after it succeeded is reported",
			"stop and report it (**odin Problems**); do not repeat the step.",
		],
		[
			"a handoff to other work is the developer's choice",
			"When they name different stages or different work, show the developer both and ask.",
		],
		[
			"a handoff never clears a stop",
			"On exit 1 the stop above holds, whatever the handoff says.",
		],
		[
			"pr-confirm waits for the developer",
			"once the developer confirms, `/odin:pr` still checks that commit itself",
		],
	])("%s", (_rule, text) => {
		expect(section("Next Step")).toContain(text);
	});

	it("is named in the core contract with its stop", () => {
		expect(flat("skills/_shared/candidate-workflow.md")).toContain(
			"Run `odin next`: exit 1 is a stop for the developer, never permission.",
		);
	});

	it("is read, not acted on, when a handoff is resumed", () => {
		const text = flat("skills/resume-handoff/SKILL.md");
		expect(text).toContain(
			"do not act on it before the developer agrees in Step 3.",
		);
		expect(text).toContain(
			"When it names another step than the handoff, show both there and let the developer choose",
		);
	});
});

describe("odin preserve in the skills", () => {
	it("copies, lists what the removal deletes, asks, and only then removes", () => {
		const text = section("Removing A Worktree");
		const steps = [
			"1. Run `odin preserve --worktree <path>` first. It makes the copies and removes nothing.",
			"2. Run `git -C <path> status --short --branch --ignored`.",
			"3. Show the developer every `data.skipped` row (`path`, `reason`) and every `!!` row outside `.odin/`. None of them is copied, and the removal deletes them all.",
			"4. Once the developer agrees, run it again with `--remove`",
		].map((step) => text.indexOf(step));
		expect(steps).not.toContain(-1);
		expect(steps).toEqual([...steps].sort((a, b) => a - b));
	});

	it.each([
		[
			"commits on no branch are the developer's choice",
			"show the developer its commits and ask which branch should keep them before you go on.",
		],
		[
			"a refusal never falls back to git",
			"Report it and stop; never fall back to `git worktree remove` or a forced delete.",
		],
	])("%s", (_rule, text) => {
		expect(section("Removing A Worktree")).toContain(text);
	});

	it("shows what will be deleted before /odin:pr asks to clean up", () => {
		const text = flat("skills/pr/SKILL.md");
		expect(text).toContain(
			"Before you ask, when the plan has an `odin preserve` line, run that line without `--remove`",
		);
		expect(text).toContain(
			"a broken answer or a failed command is reported and stops the cleanup, and the question also lists every `data.skipped` file and every `!!` row outside `.odin/`",
		);
	});
});

describe("odin reprove-red's slice flags in the skills", () => {
	it("names the slice for stacked slices and never drops the flag on a refusal", () => {
		const text = section("Re-proof Links And Follow-Up Runs");
		expect(text).toContain(
			"`odin reprove-red --slice-file <path> <preflight line>`",
		);
		expect(text).toContain(
			"(for a flat design, not the head of its `branch:`)",
		);
		expect(text).toContain("never drop the flag to get past it.");
	});
});
