import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Prompt regressions for the single odin chain (S11): they inspect files, not agent compliance.
const repo = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(repo, path), "utf8");

const filesUnder = (dir) =>
	readdirSync(join(repo, dir), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));

describe("one odin chain", () => {
	it("retires blueprint from live sources", () => {
		expect(existsSync(join(repo, "skills/blueprint"))).toBe(false);
		const live = [
			...["skills", "agents", "evals"].flatMap(filesUnder),
			join(repo, ".claude-plugin/marketplace.json"),
		];
		const mentions = live
			.filter((file) => /blueprint|\bBP-1\b/i.test(readFileSync(file, "utf8")))
			.map((file) => relative(repo, file).replaceAll("\\", "/"));
		expect(mentions).toEqual([]);
	});

	it("implement is model-invocable and still needs the build authorized", () => {
		const implement = read("skills/implement/SKILL.md");
		const frontmatter = implement.split(/^---\s*$/m)[1];
		expect(frontmatter).not.toMatch(/^disable-model-invocation:\s*true/m);
		for (const skill of [implement, read("skills/plan/SKILL.md")]) {
			expect(skill).not.toMatch(/human-invoked|user-invoked/i);
		}
		const joined = implement.replace(/\s+/g, " ");
		expect(joined).toMatch(
			/Another skill may start this skill as its next step/i,
		);
		expect(joined).toMatch(
			/still needs an agreed brief, workspace, and \*\*Build authorization\*\*[^.]*before any source edit, and asks the developer only for what is not already recorded/i,
		);
		expect(read("skills/create-handoff/SKILL.md")).toMatch(
			/^disable-model-invocation:\s*true/m,
		);
	});

	const nextStepLines = (skill) =>
		read(`skills/${skill}/SKILL.md`)
			.split(/\r?\n/)
			.filter((line) => /^\s*\*\*Next step:\*\* `\/odin:[a-z-]+/.test(line));

	it.each([
		["discover", "research"],
		["research", "design"],
		["design", "implement"],
		["plan", "implement"],
		["implement", "deep-review"],
		["deep-review", "validate"],
		["validate", "pr"],
		["revise", "implement"],
		["explore", "design"],
	])(
		"each pipeline skill names its next step after /clear: %s",
		(skill, next) => {
			const lines = nextStepLines(skill);
			expect(lines).toHaveLength(1);
			expect(lines[0].match(/`\/odin:([a-z-]+)/)[1]).toBe(next);
			expect(lines[0]).toMatch(/run `\/clear` first, then this command/i);
		},
	);

	// Fenced blocks are text the agent prints (closing-message templates), not steps.
	const FENCED = /^\s*```[\s\S]*?^\s*```/gm;
	const PIPELINE = [
		"discover",
		"research",
		"design",
		"plan",
		"implement",
		"deep-review",
		"validate",
	];

	it("the handoff instruction stands outside the printed closing message", () => {
		// S17 revision 1 (B159): an instruction inside a template is printed, never run.
		for (const skill of PIPELINE) {
			const path = `skills/${skill}/SKILL.md`;
			const text = read(path);
			const outside = text.replace(FENCED, "").replace(/\s+/g, " ");
			expect.soft(outside, path).toContain('handoff.mjs" write --next');
			expect.soft(outside, path).toContain("unless a stop is pending");
			const fenced = text.match(FENCED) ?? [];
			expect
				.soft(
					fenced.filter((block) => block.includes("handoff.mjs")),
					path,
				)
				.toEqual([]);
		}
	});

	it("pipeline skills write a handoff and the clear hook is registered", () => {
		// S17 (D37): the stage that ends writes the handoff the clear hook shows once
		// (where the instruction stands: B159 above).
		for (const skill of PIPELINE)
			expect(read(`skills/${skill}/SKILL.md`), skill).toContain("handoff.mjs");
		const sessionStart = JSON.parse(read("hooks/hooks.json")).hooks
			.SessionStart;
		const clear = sessionStart.filter((entry) => entry.matcher === "clear");
		expect(clear).toHaveLength(1);
		expect(clear[0].hooks).toHaveLength(1);
		expect(clear[0].hooks[0].command).toContain(
			"hooks/chain-handoff-restore.mjs",
		);
		const compact = sessionStart.filter((entry) => entry.matcher === "compact");
		expect(compact).toHaveLength(1);
		expect(compact[0].hooks[0].command).toContain("session-state-restore.mjs");
	});

	it("the retire hook is registered for stage starts", () => {
		// S31 (D41): a typed or model-started chain stage retires the pending handoff
		const hooks = JSON.parse(read("hooks/hooks.json"));
		const retires = (entry) =>
			entry.hooks.some((hook) =>
				hook.command.includes("hooks/chain-handoff-retire.mjs"),
			);
		expect(hooks.hooks.UserPromptExpansion.filter(retires)).toHaveLength(1);
		const post = hooks.hooks.PostToolUse.filter(retires);
		expect(post).toHaveLength(1);
		const matcher = new RegExp(`^(?:${post[0].matcher})$`);
		expect(matcher.test("Skill")).toBe(true);
		expect(matcher.test("Bash")).toBe(false);
		expect(hooks.description).toMatch(
			/retired when the next chain stage starts/,
		);
	});

	it("the issue-drafts hook is registered and the manifest names the repository", () => {
		// S20 (D43): pending odin issue drafts are shown at session start
		const hooks = JSON.parse(read("hooks/hooks.json"));
		const pending = hooks.hooks.SessionStart.filter((entry) =>
			entry.hooks.some((hook) =>
				hook.command.includes("hooks/odin-issue-pending.mjs"),
			),
		);
		expect(pending).toHaveLength(1);
		const matcher = new RegExp(`^(?:${pending[0].matcher || ".*"})$`);
		for (const source of ["startup", "resume", "clear"])
			expect(matcher.test(source), source).toBe(true);
		expect(hooks.description).toMatch(
			/pending odin issue drafts shown at session start/,
		);
		expect(JSON.parse(read(".claude-plugin/plugin.json")).repository).toBe(
			"https://github.com/TheMastermindPT/odin",
		);
	});
});
