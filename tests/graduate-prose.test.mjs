// tests/graduate-prose.test.mjs: the Graduate-to-Rule prose (W4 #2 Slice 3), wired
// verbatim from the prose owner's pack. The new /odin:graduate skill
// (skills/graduate/SKILL.md) states its two tracks, its hard rules and the commands
// that prove each track; init, annotate, deep-review and architectural-review point at
// it; docs/reference.md's counts match the shipped skills and `odin --help`; the CHANGELOG
// carries it under [Unreleased]. Every piece is plain: no em dash.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = "skills/graduate/SKILL.md";
const EM_DASH = String.fromCodePoint(0x2014);

const read = (rel) =>
	readFileSync(join(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");

/** Fails unless `rel` holds `piece` exactly once. */
const once = (rel, piece) => {
	expect(read(rel).split(piece), `${rel} holds once: ${piece}`).toHaveLength(2);
};

/** The shipped skills: folders under skills/ holding a SKILL.md. */
const shippedSkills = () =>
	readdirSync(join(ROOT, "skills"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.filter((entry) => existsSync(join(ROOT, "skills", entry.name, "SKILL.md")))
		.map((entry) => entry.name);

/** The commands `odin --help` lists, without `help` and `version`. */
const standaloneCommands = () => {
	const res = spawnSync(
		process.execPath,
		[join(ROOT, "bin", "odin"), "--help"],
		{
			cwd: ROOT,
			encoding: "utf-8",
		},
	);
	expect(res.status, res.stderr).toBe(0);
	return JSON.parse(res.stdout)
		.data.commands.map((command) => command.name)
		.filter((name) => name !== "help" && name !== "version");
};

describe("the /odin:graduate skill", () => {
	it("is shipped, with its name, a description and the tools it needs", () => {
		expect(shippedSkills()).toContain("graduate");
		const fm = parseFrontmatter(read(SKILL));
		expect(fm.name).toBe("graduate");
		expect(fm.description).toContain(".odin/rules/<id>.yml");
		expect(fm.description).toContain(".odin/lessons/<id>.md");
		expect(fm.description).toContain("Never edits product code");
		expect(fm["allowed-tools"]).toBe(
			"Read, Edit, Write, Bash(*), Glob, Grep, ask_user_question",
		);
	});

	it("states the hard rules: no product-code edits, no regex, no inline silencing, no unconfirmed commits", () => {
		for (const rule of [
			"- **Never edit product code to fix existing violations.**",
			"- **Never write a regex approximation.**",
			"- **Never silence rules with inline comments.**",
			"- **Never commit, push, or modify `.odin/config.json` without developer confirmation.**",
		])
			once(SKILL, rule);
	});

	it("Track A: a JSON-formatted YAML rule, proved red then green by `odin ratchet --selftest`", () => {
		const text = read(SKILL);
		once(SKILL, "1. **Write `.odin/rules/<id>.yml` as JSON-formatted YAML**");
		once(SKILL, "4. **Verify red-then-green with `odin ratchet --selftest`:**");
		expect(text).toContain("`.odin/rules/tests/<id>-test.yml`");
		const red = text.indexOf(
			'observing `verdict: "changes-required"` (`FAIL <id>`)',
		);
		const green = text.indexOf(
			'confirming `verdict: "acceptable"` (`PASS <id>`)',
		);
		expect(red).toBeGreaterThan(0);
		expect(green).toBeGreaterThan(red);
		expect(text).toContain(
			"never claim selftest proof without running `ast-grep`",
		);
	});

	it("Track B: a lesson in `.odin/lessons/`, mirrored with its marker, checked by `odin lessons check`", () => {
		const text = read(SKILL);
		once(SKILL, "1. **Write `.odin/lessons/<id>.md`**");
		expect(text).toContain("<!-- odin-lesson: <id> -->");
		once(SKILL, "3. **Verify with `odin lessons check`:**");
		expect(text).toContain(
			"Confirm that zero product files were edited and nothing was committed.",
		);
	});

	it("has no em dash", () => {
		expect(read(SKILL)).not.toContain(EM_DASH);
	});
});

describe("the skills that point at /odin:graduate", () => {
	const POINTERS = [
		[
			"skills/init/SKILL.md",
			"the ratchet rules under `.odin/rules/` and the Defect Memory lessons under `.odin/lessons/`",
		],
		[
			"skills/annotate/SKILL.md",
			"tagged with `<!-- odin-lesson: <id> -->`. Preserve those markers when refreshing a guide, and run `odin lessons check`",
		],
		[
			"skills/deep-review/SKILL.md",
			"**Graduate (when triggered):** if any verified finding carries `mechanizable`",
		],
		[
			"skills/deep-review/references/core-prompts.md",
			"**Mechanizable tag (optional):** if a finding represents a recurring structural defect",
		],
		[
			"skills/deep-review/references/core-prompts.md",
			"If a verified sink pattern is structurally checkable by an AST pattern (no regex), end its note with `mechanizable:",
		],
		[
			"skills/deep-review/references/artifact-and-presentation.md",
			'- **Optional `mechanizable` field on store records:** when a reviewer flags a recurring structural check, persist it on the `add-many` JSON object as `"mechanizable":',
		],
		[
			"skills/architectural-review/references/synthesis-and-plan.md",
			"- Recurring findings tagged `mechanizable` or classified `Still-open` / `Regressed` can graduate via `/odin:graduate <fp or finding ID>`.",
		],
		[
			"skills/architectural-review/references/triage-and-store.md",
			"Optional `mechanizable` (one non-empty line, at most 200 characters, set at add time only)",
		],
	];

	it.each(POINTERS)("%s carries its line once", (rel, piece) => {
		once(rel, piece);
	});
});

describe("docs/reference.md and CHANGELOG.md", () => {
	it("the reference's counts match the shipped skills and `odin --help`", () => {
		const reference = read("docs/reference.md");
		const skills = shippedSkills().length;
		const commands = standaloneCommands().length;
		expect(reference).toContain(`**${skills} composable slash workflows,`);
		expect(reference).toContain(`${commands} standalone \`odin\` CLI commands`);
		expect([skills, commands]).toEqual([21, 30]);
	});

	it("the reference names /odin:graduate in the Support row and `odin lessons` among the gates", () => {
		const reference = read("docs/reference.md");
		const support = reference
			.split("\n")
			.filter((line) => line.startsWith("| **Support** |"));
		expect(support).toHaveLength(1);
		expect(support[0]).toContain("`/odin:graduate`");
		expect(reference).toContain(
			"`odin ratchet` (`--update`, `--selftest`), `odin lessons` (`check`, `list`)",
		);
		expect(reference).not.toContain("- **Graduate-to-Rule & Defect Memory:**");
	});

	it("the CHANGELOG adds /odin:graduate under [Unreleased], above the release", () => {
		const changelog = read("CHANGELOG.md");
		const unreleased = changelog.indexOf("## [Unreleased]");
		const entry = changelog.indexOf(
			"- **Graduate-to-Rule and Defect Memory (`/odin:graduate`):**",
		);
		const release = changelog.indexOf("## [0.2.0]");
		expect(unreleased).toBeGreaterThan(0);
		expect(entry).toBeGreaterThan(unreleased);
		expect(release).toBeGreaterThan(entry);
	});
});
