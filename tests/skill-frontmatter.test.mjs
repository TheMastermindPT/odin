// tests/skill-frontmatter.test.mjs — every shipped skill's frontmatter is valid YAML with a
// string `description` (W3 F4 CR3). Odin's own parser (skills/_shared/frontmatter.mjs) is
// lenient: it reads `key: value` lines and would accept an unquoted value that real YAML
// rejects, such as annotate's old `description: Generate ... two modes: default ...`, where
// the inner `: ` starts a nested mapping and a harness loading the skill fails to parse it.
// So each line is held to the plain-scalar rules too: an unquoted value never holds `: ` or
// ` #` and never starts with a YAML indicator character; a quoted value is one closed scalar.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const read = (rel) =>
	readFileSync(join(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");

/** Every `SKILL.md` under skills/, repo-relative with forward slashes. */
const skillFiles = () =>
	readdirSync(join(ROOT, "skills"), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name === "SKILL.md")
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(ROOT.length).replace(/\\/g, "/"),
		);

/** The lines between the opening `---` and the closing `---`, or null when absent. */
const frontmatterLines = (text) => {
	if (!text.startsWith("---\n")) return null;
	const end = text.indexOf("\n---\n", 3);
	return end === -1 ? null : text.slice(4, end).split("\n");
};

const INDICATOR = /^[-?:,[\]{}#&*!|>'"%@`]/;
const DOUBLE_QUOTED = /^"(?:[^"\\]|\\.)*"$/;
const SINGLE_QUOTED = /^'(?:[^']|'')*'$/;

/** Quoted scalars: [opening quote, closed-scalar shape, problem when not closed]. */
const QUOTED = [
	['"', DOUBLE_QUOTED, "unclosed double-quoted scalar"],
	["'", SINGLE_QUOTED, "unclosed single-quoted scalar"],
];

/** Plain-scalar rules: [shape that breaks a plain scalar, problem]. */
const PLAIN_RULES = [
	[/: /, "unquoted value holds `: `"],
	[/ #/, "unquoted value holds ` #`"],
	[INDICATOR, "unquoted value starts with a YAML indicator"],
];

/** Why `value` (of top-level `key`) is not a safe one-line YAML scalar, or null. */
const valueProblem = (key, value) => {
	const quoted = QUOTED.find(([open]) => value.startsWith(open));
	if (quoted) return quoted[1].test(value) ? null : quoted[2];
	// A one-line flow collection (`argument-hint: [path]`) is valid YAML, but never a string.
	if (/^(?:\[.*\]|\{.*\})$/.test(value))
		return key === "description" ? "description is a flow collection" : null;
	return PLAIN_RULES.find(([shape]) => shape.test(value))?.[1] ?? null;
};

/** Why a top-level `line` is not a safe single-line YAML `key: value`, or null when it is.
 *  An indented line belongs to a nested block (a skill's `contract:`) and is not judged; a
 *  top-level key with no value opens such a block. */
const lineProblem = (line) => {
	if (line === "" || /^\s/.test(line)) return null;
	const m = line.match(/^([A-Za-z0-9_-]+):(?: (.*))?$/);
	if (!m) return "not a single-line `key: value`";
	return valueProblem(m[1], (m[2] ?? "").trim());
};

describe("skill frontmatter is valid YAML (W3 F4 CR3)", () => {
	const files = skillFiles();

	it("finds the shipped skills", () => {
		expect(files.length).toBeGreaterThan(10);
		expect(files).toContain("skills/annotate/SKILL.md");
	});

	it.each(files)("%s: every frontmatter line is a safe YAML scalar", (rel) => {
		const lines = frontmatterLines(read(rel));
		expect(lines, `${rel}: no frontmatter`).not.toBeNull();
		const problems = (lines ?? [])
			.map((line) => [line, lineProblem(line)])
			.filter(([, problem]) => problem !== null)
			.map(([line, problem]) => `${problem}: ${line.slice(0, 60)}`);
		expect(problems).toEqual([]);
	});

	it.each(files)(
		"%s: name and description parse as non-empty strings",
		(rel) => {
			const fm = parseFrontmatter(read(rel));
			expect(typeof fm.name).toBe("string");
			expect(typeof fm.description).toBe("string");
			expect(fm.description.length).toBeGreaterThan(0);
		},
	);

	it("the rule catches the old unquoted annotate description", () => {
		expect(
			lineProblem(
				"description: Generate or refresh Living Guidance using one engine with two modes: default inline",
			),
		).toBe("unquoted value holds `: `");
		expect(
			lineProblem('description: "two modes: default inline or opt-in shadow"'),
		).toBeNull();
		expect(lineProblem('description: "unclosed')).toBe(
			"unclosed double-quoted scalar",
		);
	});
});
