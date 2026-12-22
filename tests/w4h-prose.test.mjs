// tests/w4h-prose.test.mjs: the W4h prose pins. The implement and commit skills each
// say once how to commit on main without a prompt: only the developer approves
// main, with the same local marker as any branch (W4 fix 1 A, which removed the
// prototype relaxation of the commit gate; round 2 R6 names the command); the
// architectural review's Risk Rollup reads `maturity` (D). No doc or skill describes
// a prototype relaxation any more (Q34).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skillCorpus } from "./helpers/skill-refs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) =>
	readFileSync(join(ROOT, path), "utf-8").replace(/\r\n/g, "\n");

/** `text` holds `sentence` exactly once. */
const once = (text, sentence) => text.split(sentence).length - 1;

// W4 fix 1 round 2 R6: the Tech Lead's wording, verbatim; it names who approves
// main and how.
const APPROVE_MAIN =
	"To commit on main without prompts in this clone, only the developer can approve main once via `git config --local branch.main.odinApproved true` (either in their shell or by answering the hook's prompt when they ask you to set it; never set it unasked).";
const OLD_APPROVE_MAIN =
	"To commit on main without a prompt, approve main once (the same branch approval as any branch).";
// The removed relaxation's key, as the old prose and docs spelled it.
const RELAXATION = /odin\.maturity|git config odin|solo relaxation/;

const ROLLUP_MATURITY =
	"Read `maturity` from `.odin/config.json`: with `prototype`, lead the Risk Rollup with the findings that block shipping and list hardening items as later work; with `production`, lead with data-safety and rollback items.";

describe("W4h B and D: maturity in the skills", () => {
	it("implement names it once, after the one-commit-per-slice rule", () => {
		const text = read("skills/implement/SKILL.md");
		expect(once(text, APPROVE_MAIN)).toBe(1);
		expect(text).not.toContain(OLD_APPROVE_MAIN);
		expect(text.indexOf(APPROVE_MAIN)).toBeGreaterThan(
			text.indexOf("The slice ends as exactly one commit"),
		);
	});

	it("D: the architectural review's Risk Rollup reads maturity, once, in Step 11", () => {
		// W4-T2 C3: Step 11 items 2-6 moved verbatim to synthesis-and-plan.md.
		expect(read("skills/architectural-review/SKILL.md")).toContain(
			"Then read `references/synthesis-and-plan.md` §Polish plan and run its items 2 to 6 in order.",
		);
		expect(read("skills/architectural-review/SKILL.md")).not.toContain(
			ROLLUP_MATURITY,
		);
		const text = read(
			"skills/architectural-review/references/synthesis-and-plan.md",
		);
		expect(once(text, ROLLUP_MATURITY)).toBe(1);
		// W4-T2 T3: once across the whole split skill, not only in this file.
		const corpus = skillCorpus("architectural-review", { templates: true });
		expect(corpus.reduce((n, t) => n + once(t.text, ROLLUP_MATURITY), 0)).toBe(
			1,
		);
		const at = text.indexOf(ROLLUP_MATURITY);
		expect(at).toBeGreaterThan(text.indexOf("4. **Write the Risk Rollup"));
		expect(at).toBeLessThan(text.indexOf("5. **Draw the ASCII phase"));
	});

	it("commit names it once, in its Important list", () => {
		const text = read("skills/commit/SKILL.md");
		expect(once(text, `- ${APPROVE_MAIN}`)).toBe(1);
		expect(text).not.toContain(OLD_APPROVE_MAIN);
		expect(text.indexOf(APPROVE_MAIN)).toBeGreaterThan(
			text.indexOf("## Important:"),
		);
	});

	it("W4 fix 1 A: no skill or doc describes a prototype relaxation (Q34)", () => {
		const paths = [
			"skills/implement/SKILL.md",
			"skills/commit/SKILL.md",
			"README.md",
			"docs/reference.md",
			"SECURITY.md",
			"hooks/hooks.json",
		];
		const naming = paths.filter((path) => RELAXATION.test(read(path)));
		expect(naming).toEqual([]);
	});

	it("W4 fix 1 round 2 CV8: the hooks file and the public docs say prototype only as a maturity setting", () => {
		const paths = [
			"hooks/hooks.json",
			"README.md",
			"docs/reference.md",
			"SECURITY.md",
		];
		const naming = paths.flatMap((path) =>
			read(path)
				.split("\n")
				.filter((line) => /prototype/i.test(line))
				.map((line) => `${path}: ${line}`),
		);
		// The Settings row lists the value and says it relaxes no gate.
		expect(naming).toEqual([
			expect.stringMatching(
				/^docs\/reference\.md: \| `maturity` \|.*Never relaxes safety gates\./,
			),
		]);
	});
});

// W4 fix 1 round 3 T8: the Tech Lead's wording, verbatim.
const GUARD_LIMITS =
	"Remaining limits on the `.git` shell guard: inline interpreter code (`node -e`, `python -c`, scripts) is not inspected, arguments outside firm write positions (redirects, copy/move destinations, in-place editor files, link makers, PowerShell path parameters, and `.NET` file methods) are checked best-effort by their literal text and globs, and after a directory change the hook cannot follow only firm relative targets ask.";
const OLD_INTERPRETER_TAIL =
	"; interpreter code (`node -e`, `python -c`) is not seen.";

describe("W4 fix 1 round 3 T8: the .git guard's remaining limits", () => {
	it("SECURITY.md names them once, just before the odin broken-input sentence", () => {
		const text = read("SECURITY.md");
		expect(once(text, GUARD_LIMITS)).toBe(1);
		expect(text).not.toContain(OLD_INTERPRETER_TAIL);
		expect(text).toContain(
			`except odin's own \`<git folder>/odin/\` state. ${GUARD_LIMITS} An odin call it cannot read for sure`,
		);
	});

	it("the hook header names the same three limits", () => {
		const header = read("hooks/approve-outward-actions.mjs").split(
			"\nimport ",
		)[0];
		expect(header).toContain("Remaining limits of the git-folder guard:");
		expect(header).toMatch(/interpreter code[^.]*\(D11\)/);
		expect(header).toMatch(/best effort[^.]*computed/);
		expect(header).toMatch(/unknown place[^.]*best-effort argument/);
		expect(header).not.toContain("—");
	});
});
