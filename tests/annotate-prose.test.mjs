// tests/annotate-prose.test.mjs — the W3c Slice 5c prose, wired verbatim (the prose
// owner's wording, each piece pinned by its SHA-256): the whole skills/annotate/SKILL.md
// (the one Living Guidance engine that replaces annotate-inline, annotate-guidance and
// migrate-to-guidance); the Living Guidance paragraph of skills/_shared/candidate-workflow.md,
// a blank-line-separated block right after the S4c `odin map sync` / `publish` /
// `import-map` paragraph and right before `## Intent And Brief`; and
// docs/reference.md's `| **Support** |` row. The three retired skill names are gone from
// skills/, README.md and docs/reference.md.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const read = (rel) =>
	readFileSync(join(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const SKILL = "skills/annotate/SKILL.md";
const SKILL_SHA256 =
	"8f95ad938a2a5c2a4de8050ee30099c161f6b56a3a9f3ae3218da15046e68eb2";
const WORKFLOW = "skills/_shared/maps-and-guidance.md";
const S4C_END = "and refuses to overwrite an existing map (exit 2).";
const LIVING_HEADING = "\n\n## Living Guidance\n\n";
const PARAGRAPH_SHA256 =
	"6fd2cbd044a304e1d841ac6289d6ca6fb0cdcca3c8b8d8cc31734543fedf1e2a";
const SUPPORT_ROW_SHA256 =
	"283c789b631fab6eaa5ec22d42ac7e15e08d7531a59cf2587a5c6dfebfd0b4a0";
const RETIRED = ["annotate-inline", "annotate-guidance", "migrate-to-guidance"];

/** The Living Guidance paragraph in maps-and-guidance.md, right after the S4c one. */
const s5Paragraph = () => {
	const text = read(WORKFLOW);
	const anchor = `${S4C_END}${LIVING_HEADING}`;
	const start = text.indexOf(anchor);
	expect(start).toBeGreaterThan(0);
	return text.slice(start + anchor.length).replace(/\n$/, "");
};

const supportRows = () =>
	read("docs/reference.md")
		.split("\n")
		.filter((line) => line.startsWith("| **Support** |"));

/** Every file under `dir`, repo-relative with forward slashes. */
const filesUnder = (dir) =>
	readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(ROOT.length).replace(/\\/g, "/"),
		);

describe("W3c Slice 5c prose, verbatim at its anchors", () => {
	it("skills/annotate/SKILL.md is the prose owner's file, byte for byte", () => {
		expect(sha(read(SKILL))).toBe(SKILL_SHA256);
	});

	it("candidate-workflow.md: the Living Guidance paragraph follows the S4c one, before Intent And Brief", () => {
		const paragraph = s5Paragraph();
		expect(paragraph).not.toContain("\n");
		expect(sha(paragraph)).toBe(PARAGRAPH_SHA256);
		expect(read(WORKFLOW).split(paragraph)).toHaveLength(2);
	});

	it("docs/reference.md: the Support row is the prose owner's row, exactly once", () => {
		const rows = supportRows();
		expect(rows).toHaveLength(1);
		expect(sha(rows[0])).toBe(SUPPORT_ROW_SHA256);
	});

	it("the key rules are stated: one engine, two modes, the shim, read-only staleness, never blocks", () => {
		const paragraph = s5Paragraph();
		for (const rule of [
			"one engine (`/odin:annotate`) with two modes",
			"a 1-line `@AGENTS.md` `CLAUDE.md` shim",
			"with no state file",
			"and never blocks",
			"when shadow mode is off, the hook exits without spawning git",
		])
			expect(paragraph).toContain(rule);
		const skill = read(SKILL);
		for (const rule of [
			"name: annotate\n",
			"Never reference scripts or hooks that do not exist in the plugin.",
			"never silently overwrite custom rules",
			"Never dispatch Pass 2 without confirmation.",
			'`node "${CLAUDE_PLUGIN_ROOT}/skills/annotate/_helpers/recon.mjs" "<target-directory>"`',
			"On exit 1 with a `broken` `target` row, show its `recon: broken:` line and stop.",
			"With only manifest rows, keep the counts, show the lines and ask the developer how to go on.",
			"Never estimate a count or treat a broken manifest as empty.",
			"When a `note:` says `showing` (a cap), rerun recon on the largest subfolders listed before Step 2.",
			"Counts come from recon, never from the agent.",
			"whose recon `total=` count is > 10",
		])
			expect(skill).toContain(rule);
		for (const sentence of [
			'The injector activates only when `.odin/config.json` sets `"guidance": { "mode": "shadow" }`.',
			"If the developer passed `mode=shadow` and `.odin/config.json` does not yet enable shadow mode, ask via `ask_user_question` before writing or updating `.odin/config.json` to enable it.",
			"start from the exact refresh scope that `odin doctor` / `odin status` already computed (which excludes guided subfolders and, for the root guide, non-structural commits).",
			"`git --no-optional-locks diff <last-sha>..HEAD -- <file-from-scope>`",
			'In `shadow` mode, if `.odin/config.json` does not yet set `"guidance": { "mode": "shadow" }`, update `.odin/config.json` only after developer confirmation (preserving all existing keys);',
			"otherwise note clearly that the PostToolUse injector stays inactive until shadow mode is enabled in `.odin/config.json`.",
			"- `## Nested Guides` (bulleted index",
		])
			expect(skill.split(sentence), sentence).toHaveLength(2);
		for (const piece of [paragraph, skill, supportRows()[0]])
			expect(piece).not.toContain("—");
	});

	it("the retired skills are gone: no folder, and no mention in skills/, README.md or docs/reference.md", () => {
		for (const name of RETIRED)
			expect(existsSync(join(ROOT, "skills", name)), name).toBe(false);
		const mentions = [
			...filesUnder("skills"),
			"README.md",
			"docs/reference.md",
		].flatMap((rel) =>
			RETIRED.filter((name) => read(rel).includes(name)).map(
				(name) => `${rel}: ${name}`,
			),
		);
		expect(mentions).toEqual([]);
	});

	it(
		"validate-skills reports OK on the shipped skills",
		() => {
			const out = execFileSync(
				process.execPath,
				[join(ROOT, "skills/_shared/validate-skills.mjs")],
				{ cwd: ROOT, encoding: "utf-8" },
			);
			expect(out).toContain("validate-skills: OK");
		},
		scaled(60_000),
	);
});
