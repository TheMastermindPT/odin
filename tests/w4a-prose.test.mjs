// tests/w4a-prose.test.mjs — slice W4a (W3 Run 2 Part 2): the skill prose names the rules
// the W4a fixes added, so a later edit cannot drop them silently.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pointerTo } from "./helpers/deep-review-refs.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const joined = (path) =>
	readFileSync(join(ROOT, path), "utf-8").replace(/\s+/g, " ");

const GATES = "skills/deep-review/references/pre-wave-gates.md";
const SKILL = "skills/deep-review/SKILL.md";
const PROMPTS = "skills/deep-review/references/core-prompts.md";

describe("W4a prose pins", () => {
	it("A: the AST gates run ast-grep with --lang auto and read unchecked: as partial", () => {
		const text = joined(GATES);
		expect(text).toMatch(
			/structural\.mjs" --tool ast-grep --pattern '<P>' --lang auto/,
		);
		expect(text).toMatch(
			/`unchecked:` header line names files that were not scanned: the gate is partial, not clean/,
		);
	});

	it("C: Wave-2 dispatch batches at the host's 20-agent cap and moves large shared context to files", () => {
		const text = joined(SKILL);
		expect(text).toMatch(
			/`WAVE2_MAX_AGENTS = 20`, the host's concurrent-subagent cap/,
		);
		expect(text).toMatch(
			/at most `WAVE2_MAX_AGENTS` Agent calls per message; queue the rest and start each one as a slot frees/,
		);
		expect(text.match(/= 20`/g)).toHaveLength(1);
		// W4-T1 A: the shared-context rule moved verbatim to core-prompts.md.
		expect(text).toMatch(
			pointerTo("core-prompts.md", "Shared context in files"),
		);
		const prompts = joined(PROMPTS);
		expect(prompts).toMatch(
			/when the Discovery Map plus the lens block is over 8 KB, write each once to a file in the scratchpad, byte-identical/,
		);
		expect(prompts).toMatch(
			/every agent reads the same bytes, and nothing in the files is per-agent/,
		);
	});

	it("D: one rule for a weakened interaction finding, said the same way in both places", () => {
		const rule =
			"An interaction finding (`I<n>`) that comes back Weakened at 🟡 is demoted to 🔵 suggestion: the one exception to its no-🔵 rule.";
		// W4-T1 A: the Step 4b copy moved verbatim to core-prompts.md §Interaction Sweep.
		expect(joined(SKILL)).toMatch(
			pointerTo("core-prompts.md", "Interaction Sweep"),
		);
		for (const path of [
			PROMPTS,
			"skills/deep-review/references/severity-model.md",
		])
			expect.soft(joined(path), path).toContain(rule);
	});

	it("B: the duplication gate merges each root's reports with --root and says why", () => {
		const text = joined(GATES);
		expect(text).toMatch(/jscpd-merge\.mjs" --root <root> <first>/);
		expect(text).toMatch(
			/pass `--root <root>` before that root's reports\. Intersecting with `changedFiles` needs the repo-relative paths `--root` gives/,
		);
	});

	it("G: the marketplace entry describes the plugin the way plugin.json does", () => {
		const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf-8"));
		const plugin = json(".claude-plugin/plugin.json");
		const entry = json(".claude-plugin/marketplace.json").plugins.find(
			(p) => p.name === plugin.name,
		);
		expect(entry?.description).toBe(plugin.description);
	});
});
