// tests/map-github-prose.test.mjs — the W3c Slice 4c prose, wired verbatim (the prose
// owner's wording, each piece pinned by its SHA-256): the `odin map sync` / `odin map
// publish` / `odin import-map` paragraph of skills/_shared/candidate-workflow.md, a
// blank-line-separated block right after the S4a/S4b map/board paragraph (the S5
// Living Guidance paragraph follows it); and the whole skills/wayfinder/SKILL.md. Every flag the
// skill names must be one the parsers and usage lines of `odin map`, `odin board`,
// `odin import-map` and `odin status` know, so the skill and the CLI cannot drift apart.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOARD_OPTIONS, boardCommand } from "../src/board.ts";
import { IMPORT_MAP_OPTIONS, importMapCommand } from "../src/import-map.ts";
import { MAP_OPTIONS, mapCommand } from "../src/map.ts";
import { STATUS_OPTIONS, statusCommand } from "../src/status.ts";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8").replace(
		/\r\n/g,
		"\n",
	);

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const BOARD_HTML_END =
	"(`--open`, `--stdout`, and `--text` are mutually exclusive, exit 2).";
const PARAGRAPH_SHA256 =
	"71fd9a18899b9af41ec3241b4e721c25cbdd91d889a4c93202eca3d83254e4c5";
const SKILL = "skills/wayfinder/SKILL.md";
const SKILL_SHA256 =
	"d4dbd2d38afb73725f64697963c81e0b97cc947c33d26196321b33137aeb82df";
const MAPS_REF = "skills/_shared/maps-and-guidance.md";
/** What publish writes about dependencies, and what it leaves alone: in both files. */
const ISSUE_TEXT =
	"A new issue lists what its item depends on and the reason from `needs`, or says that the map gives none. Publish never changes the text of an existing issue, only its title; when a reason changes later, edit the issue by hand.";

/** The paragraph right after the S4a/S4b one in maps-and-guidance.md (before
    `## Living Guidance`, annotate-prose.test.mjs). */
const s4cParagraph = () => {
	const text = read(MAPS_REF);
	const start = text.indexOf(`${BOARD_HTML_END}\n\n`);
	const end = text.indexOf("\n\n", start + BOARD_HTML_END.length + 2);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	return text.slice(start + BOARD_HTML_END.length + 2, end);
};

describe("W3c Slice 4c prose, verbatim at its anchor", () => {
	it("maps-and-guidance.md: the GitHub paragraph follows the map/board one, before Living Guidance", () => {
		const paragraph = s4cParagraph();
		expect(paragraph).not.toContain("\n");
		expect(sha(paragraph)).toBe(PARAGRAPH_SHA256);
		const text = read(MAPS_REF);
		expect(text.split(paragraph)).toHaveLength(2);
	});

	it("the key rules are stated: read-only sync, dry run, the gate, markers, ask first, no overwrite", () => {
		const paragraph = s4cParagraph();
		for (const rule of [
			"`odin map sync <effort>` is read-only against GitHub",
			"`.odin/maps/<effort>.snapshot.json`",
			"is dry-run by default and never writes to GitHub without `--apply`",
			"pre-send secret and personal-path gate over every outgoing title and body, and every reason in `needs` (exit 2, zero echo on any hit)",
			ISSUE_TEXT,
			"`<!-- odin-map:<effort>:<id> -->` markers so retries never create duplicate issues",
			"while preserving outside prose",
			"ask the developer first via `ask_user_question`",
			"the outward-action approval hook also prompts on `odin map publish --apply`",
			"refuses to overwrite an existing map (exit 2)",
		])
			expect(paragraph).toContain(rule);
		expect(paragraph).not.toContain("—");
	});

	it("skills/wayfinder/SKILL.md is the prose owner's file, byte for byte", () => {
		expect(sha(read(SKILL))).toBe(SKILL_SHA256);
		const skill = read(SKILL);
		expect(skill).toMatch(/^---\nname: wayfinder\n/);
		expect(skill).toContain(
			"Never run `--apply` without an affirmative answer.",
		);
		expect(skill).toContain("never fabricate issue states");
	});

	it("W3 F4: wayfinder names import-map's three outcomes and the re-check before title updates", () => {
		const skill = read(SKILL);
		for (const sentence of [
			"Run (passing exactly one of `--milestone`, `--label`, or `--issues`):",
			'`odin import-map --effort <slug> (--milestone <name> | --label <name> | --issues <n,n,...>) [--repo <owner/repo>] [--title "<text>"]`',
			"- `acceptable` (exit 0): `docs/maps/<effort>.md` was created and validated.",
			"- `uncertain` (exit 0, `data.path: null`): nothing was written (for example `gh` is unavailable or unauthenticated, or zero issues matched the filter). Report the exact diagnostic and stop; never treat this as a completed import or fabricate a map.",
			"- `broken` (exit 2): `docs/maps/<effort>.md` already exists (never overwritten), more than 1000 issues matched, the pre-send gate tripped, or a named issue could not be fetched.",
			ISSUE_TEXT,
			"Created issue numbers are written back and re-checked before any existing issue titles are updated (stopping as `broken` with `no title updated:` if the re-check fails).",
		])
			expect(skill.split(sentence), sentence).toHaveLength(2);
	});

	it("every flag the wayfinder skill names is one the parsers and usage lines know", () => {
		const skill = read(SKILL);
		const flags = [
			...new Set(
				[...skill.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map((m) => m[1]),
			),
		];
		expect(flags).toEqual(
			expect.arrayContaining([
				"map",
				"text",
				"stdout",
				"open",
				"apply",
				"effort",
				"milestone",
				"label",
				"issues",
				"repo",
				"title",
			]),
		);
		const options = [
			...Object.keys(BOARD_OPTIONS),
			...Object.keys(MAP_OPTIONS),
			...Object.keys(IMPORT_MAP_OPTIONS),
			...Object.keys(STATUS_OPTIONS),
		];
		const usages = [boardCommand, mapCommand, importMapCommand, statusCommand]
			.map((c) => c.usage)
			.join("\n");
		for (const flag of flags) {
			expect(options, `--${flag}`).toContain(flag);
			expect(usages, `--${flag}`).toContain(`--${flag}`);
		}
	});
});
