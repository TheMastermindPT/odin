// tests/init-prose.test.mjs: the /odin:init skill (skills/init/SKILL.md), its key lines
// pinned. The skill sets a repository up through `odin init`: the dry run first, the
// diffs shown, solo or team asked with one line each, an explicit yes before `--write`,
// then `next` and `note`. The profile is asked even when nothing changes; a rerun shows
// the chosen profile's diff; the one hand edit is a consented `runners` entry for an
// ambiguous runner, checked by a rerun (PR24 CR9, CR10). Outside Claude Code the
// command runs from the plugin's bin/ folder (O4c). The prose is plain: no em dash.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = "skills/init/SKILL.md";

const read = () =>
	readFileSync(join(ROOT, SKILL), "utf-8").replace(/\r\n/g, "\n");

/** The position of `line` in the skill; fails when it is not there exactly once. */
const at = (text, line) => {
	expect(text.split(line), `${SKILL} holds once: ${line}`).toHaveLength(2);
	return text.indexOf(line);
};

const DRY_RUN = "1. Run `odin init`. It is a dry run: it writes nothing.";
const SHOW = "2. Show the developer every diff in `data.changes`";
const ASK_PROFILE = "3. Ask solo or team with one `ask_user_question`";
const SOLO =
	"- **Solo**: ignores `.odin/` for this clone only, through `.git/info/exclude`. Teammates see nothing.";
const TEAM =
	"- **Team**: ignores `.odin/` in `.gitignore` but keeps `.odin/config.json`, `.odin/config.schema.json`, the standing decisions under `.odin/decisions/`, the ratchet baselines in `.odin/ratchets.json`, the ratchet rules under `.odin/rules/` and the Defect Memory lessons under `.odin/lessons/`, so the team shares one config, one set of decisions, one set of ratchets and rules, and one Defect Memory.";
const ASK_WRITE =
	"4. Ask before writing. Only after the developer says yes, run `odin init --profile <profile> --write`.";
const NEVER_WRITE =
	"Never run `odin init --write` before the developer says yes.";
const FINISH =
	"6. If the step 4 `--write` run did not report `data.first_time: true`, show `data.next` and `data.note` as they are and stop.";
// PR24 CR9: the profile is asked even when the dry run shows no change.
const NO_CHANGE =
	"When every `action` is `none`, say so, and still ask the profile in step 3: the developer may be switching to team.";
const SAME_PROFILE =
	"When the chosen profile's dry run shows every `action` as `none`, say Odin is already set up that way and skip to step 5.";
// PR24 CR10: a rerun shows the chosen profile's diff, and the one consented edit.
const RERUN =
	"Running this skill again shows the diff for the profile the developer picks, then asks again. It changes no other config key: a valid `.odin/config.json` keeps its settings.";
const RUNNER =
	"5. For a test whose runner Odin cannot tell, you may add the `runners` entry its diagnostic names to `.odin/config.json`. Show the exact JSON first, and edit only after the developer says yes. Then rerun `odin init` to check the config.";
const EXCEPTION =
	"The one exception is step 5's `runners` entry, after the developer approves its exact JSON.";
const OUTSIDE =
	"Outside Claude Code, run `odin` from the plugin's `bin/` folder. On Windows, `bin/odin.cmd` works from PowerShell and cmd once that folder is on PATH.";

describe("the /odin:init skill", () => {
	it("frontmatter: name init, a description, and exactly the tools it needs", () => {
		const fm = parseFrontmatter(read());
		expect(fm.name).toBe("init");
		expect(fm.description.length).toBeGreaterThan(20);
		expect(fm["allowed-tools"]).toBe("Bash(*), Read, ask_user_question");
	});

	it("PR24 CR10: the description matches: switching profiles and settling a runner, no general config update", () => {
		const { description } = parseFrontmatter(read());
		expect(description).toContain("switch how .odin/ is git-ignored");
		expect(description).toContain("settle an ambiguous test runner");
		expect(description).not.toContain("update .odin/config.json");
	});

	it("the steps, in order: dry run, diffs, profile, ask before write, runner, next and note", () => {
		const text = read();
		const order = [
			DRY_RUN,
			SHOW,
			NO_CHANGE,
			ASK_PROFILE,
			SAME_PROFILE,
			ASK_WRITE,
			RUNNER,
			FINISH,
		].map((line) => at(text, line));
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(text).not.toContain("and ask nothing");
	});

	it("PR24 CR10: hand edits stay banned but for the one consented runners entry", () => {
		const text = read();
		expect(at(text, EXCEPTION)).toBeGreaterThan(at(text, NEVER_WRITE));
		expect(text).not.toContain("how the config is updated");
	});

	it("explains each profile in one line, under the profile question", () => {
		const text = read();
		expect(at(text, SOLO)).toBeGreaterThan(at(text, ASK_PROFILE));
		expect(at(text, TEAM)).toBeGreaterThan(at(text, ASK_PROFILE));
		expect(at(text, TEAM)).toBeLessThan(at(text, ASK_WRITE));
	});

	it("never writes without a yes, says what a rerun does, and says how to run it outside Claude Code", () => {
		const text = read();
		for (const line of [NEVER_WRITE, RERUN, OUTSIDE]) at(text, line);
	});

	it("asks which optional tools to install after the write, and runs only what is picked", () => {
		const text = read();
		const tools = at(text, "Show `data.tools` last");
		expect(tools).toBeGreaterThan(at(text, ASK_WRITE));
		expect(tools).toBeLessThan(at(text, FINISH));
		for (const line of [
			"Ask with `ask_user_question` which of them to install",
			"Run only the `install` commands the developer picks",
			"`odin init` itself installs nothing",
		])
			expect(at(text, line)).toBeGreaterThan(tools);
	});

	it("is short and plain: under 80 lines, no em dash", () => {
		const text = read();
		expect(text.split("\n").length).toBeLessThan(80);
		expect(text).not.toContain("—");
	});
});
