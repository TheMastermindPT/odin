// tests/heredoc-rule.test.mjs — the rule that code is written with the edit tools,
// never a shell heredoc (Git Bash on Windows strips backslashes, which corrupted
// regexes in more than one build). The wording is the Tech Lead's, wired verbatim.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const SKILL_RULE =
	"Write and edit source and test files with `Write` and `Edit` (never shell heredocs: some shells strip backslashes and corrupt escapes).";

describe("the edit-tools-not-heredocs rule", () => {
	it("implement states it in Prove Each Behavior, before the test contract", () => {
		const text = read("skills/implement/SKILL.md");
		const section = text.slice(text.indexOf("## 2. Prove Each Behavior"));
		expect(section.indexOf(SKILL_RULE)).toBeGreaterThan(-1);
		expect(section.indexOf(SKILL_RULE)).toBeLessThan(
			section.indexOf("Follow the shared test contract"),
		);
	});

	it("diagnose states it in Fix Now, beside the fast-lane workspace", () => {
		expect(read("skills/diagnose/SKILL.md")).toContain(
			`Work in the fast lane's workspace (shared **Lanes**). ${SKILL_RULE}`,
		);
	});

	it("the repository's CLAUDE.md states it under Environment", () => {
		expect(read("CLAUDE.md")).toContain(
			"- Prefer `rg` over `grep` in the shell.\n- Change every file (source, tests, skills, docs, CHANGELOG, config) with `Write` and `Edit`, never with shell heredocs, redirects, `sed -i` or ad-hoc `node -e` scripts.",
		);
	});
});
