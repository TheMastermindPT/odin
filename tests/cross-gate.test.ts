// cross-gate.test.ts — the patch gate of `odin cross run --base`, in process: each hit
// names the repository file its line is from (the `diff --git`, `---` and `+++`
// headers), header paths go through the path rules, a `secrets.allow` entry suppresses
// by (source, rule_id) with the matcher `odin scan` uses, and a hunk line that only looks
// like a header is content. No output holds a line's text.

import { describe, expect, it } from "vitest";
import { allowsFinding } from "../skills/_shared/odin-config.mjs";
import { gatePatch } from "../src/cross-gate.ts";

const HOME_NAME = ["bo", "b"].join("");
const HOME = ["", "home", HOME_NAME, "x"].join("/");

const patch = (...lines: string[]) => `${lines.join("\n")}\n`;

const TWO_FILES = patch(
	"diff --git a/src/a.ts b/src/a.ts",
	"index 1111111..2222222 100644",
	"--- a/src/a.ts",
	"+++ b/src/a.ts",
	"@@ -1,2 +1,2 @@",
	" keep",
	`-const old = "${HOME}";`,
	`+const now = "${HOME}";`,
	"diff --git a/docs/b.md b/docs/b.md",
	"index 3333333..4444444 100644",
	"--- a/docs/b.md",
	"+++ b/docs/b.md",
	"@@ -1 +1 @@",
	`-${HOME}`,
	"+gone",
);

const allow = (path: string, rule_id: string) => [
	{ path, rule_id, reason: "fixture" },
];

describe("gatePatch", () => {
	it("attributes each hit to the file its line is from; removed lines count", () => {
		expect(gatePatch(TWO_FILES, [])).toEqual({
			hits: [
				{
					file: "diff.patch",
					line: 7,
					rule_id: "personal-path",
					source: "src/a.ts",
				},
				{
					file: "diff.patch",
					line: 8,
					rule_id: "personal-path",
					source: "src/a.ts",
				},
				{
					file: "diff.patch",
					line: 14,
					rule_id: "personal-path",
					source: "docs/b.md",
				},
			],
			suppressed: [],
		});
	});

	it("an allow entry suppresses its own file's hits only, counted, never echoed", () => {
		const gate = gatePatch(TWO_FILES, allow("docs/**", "personal-path"));
		expect(gate.hits.map((h) => h.source)).toEqual(["src/a.ts", "src/a.ts"]);
		expect(gate.suppressed).toEqual([
			{ source: "docs/b.md", rule_id: "personal-path", count: 1 },
		]);
		expect(JSON.stringify(gate)).not.toContain(HOME_NAME);
	});

	it("an entry for another rule suppresses nothing", () => {
		const gate = gatePatch(TWO_FILES, allow("docs/b.md", "private-term"));
		expect(gate.hits).toHaveLength(3);
		expect(gate.suppressed).toEqual([]);
	});

	it("a deleted .env is a hit on the diff --git and --- headers, attributed to it", () => {
		const text = patch(
			"diff --git a/.env b/.env",
			"deleted file mode 100644",
			"index 5555555..0000000",
			"--- a/.env",
			"+++ /dev/null",
			"@@ -1 +0,0 @@",
			"-MODE=test",
		);
		const hit = {
			file: "diff.patch",
			rule_id: "tracked-env-file",
			source: ".env",
		};
		expect(gatePatch(text, []).hits).toEqual([
			{ ...hit, line: 1 },
			{ ...hit, line: 4 },
		]);
		expect(gatePatch(text, allow(".env", "tracked-env-file"))).toEqual({
			hits: [],
			suppressed: [{ source: ".env", rule_id: "tracked-env-file", count: 2 }],
		});
	});

	it("a renamed .env is a hit for its old path on the rename from header, attributed to that path", () => {
		const text = patch(
			"diff --git a/.env b/env.sample.txt",
			"similarity index 100%",
			"rename from .env",
			"rename to env.sample.txt",
		);
		expect(gatePatch(text, []).hits).toEqual([
			{
				file: "diff.patch",
				line: 3,
				rule_id: "tracked-env-file",
				source: ".env",
			},
		]);
	});

	it("CR1 A2: a rename whose old name holds ` b/` takes both paths from the rename headers, never a split at the first ` b/`", () => {
		const text = patch(
			"diff --git a/dir b/.env b/notes.txt",
			"similarity index 90%",
			"rename from dir b/.env",
			"rename to notes.txt",
			"index 1111111..2222222 100644",
			"--- a/dir b/.env",
			"+++ b/notes.txt",
			"@@ -1 +1 @@",
			`-${HOME}`,
			"+gone",
		);
		const gate = gatePatch(text, []);
		expect(gate.hits.map((h) => [h.line, h.rule_id, h.source])).toEqual([
			[3, "tracked-env-file", "dir b/.env"],
			[6, "tracked-env-file", "dir b/.env"],
			[9, "personal-path", "notes.txt"],
		]);
		const named = gate.hits.map((h) => h.source);
		expect(named).not.toContain("dir");
		expect(named).not.toContain(".env b/notes.txt");
	});

	it("A2: a pure rename from `project b/.env` to `env.sample.txt`, with no content headers, is blocked on its old path", () => {
		const text = patch(
			"diff --git a/project b/.env b/env.sample.txt",
			"similarity index 100%",
			"rename from project b/.env",
			"rename to env.sample.txt",
		);
		const gate = gatePatch(text, []);
		expect(gate.hits.map((h) => [h.line, h.rule_id, h.source])).toEqual([
			[3, "tracked-env-file", "project b/.env"],
		]);
	});

	it("A2: a copy gates both endpoints, its new path the source after copy to", () => {
		const text = patch(
			"diff --git a/.env b/sub/.env",
			"similarity index 100%",
			"copy from .env",
			"copy to sub/.env",
		);
		expect(gatePatch(text, []).hits.map((h) => [h.line, h.source])).toEqual([
			[3, ".env"],
			[4, "sub/.env"],
		]);
	});

	/** `path` as git quotes it: the C escapes, `"` and `\`, and octal for any other
	    control byte or a byte of 0x80 and up. */
	const gitQuoted = (path: string): string => {
		const named: { readonly [b: number]: string } = {
			7: "\\a",
			8: "\\b",
			9: "\\t",
			10: "\\n",
			11: "\\v",
			12: "\\f",
			13: "\\r",
			34: '\\"',
			92: "\\\\",
		};
		const body = [...new TextEncoder().encode(path)]
			.map(
				(byte) =>
					named[byte] ??
					(byte < 0x20 || byte >= 0x7f
						? `\\${byte.toString(8).padStart(3, "0")}`
						: String.fromCharCode(byte)),
			)
			.join("");
		return `"${body}"`;
	};

	it.each([
		["a carriage return", "fixtures/a\rb.ts"],
		["every named escape", "x\x07\b\f\n\r\t\v.ts"],
		["a quote and a backslash", 'q"x\\y.ts'],
		["UTF-8 as octal bytes", "café/über.ts"],
		["another control byte", "c\x01d.ts"],
	])("CR1: a quoted path with %s round-trips exactly", (_, name) => {
		const a = gitQuoted(`a/${name}`);
		const b = gitQuoted(`b/${name}`);
		const text = patch(
			`diff --git ${a} ${b}`,
			"index 1111111..2222222 100644",
			`--- ${a}`,
			`+++ ${b}`,
			"@@ -1 +1 @@",
			`-${HOME}`,
			"+gone",
		);
		expect(gatePatch(text, []).hits.map((h) => h.source)).toEqual([name]);
	});

	it("CR1: an allow entry for the letter-decoded name never suppresses a carriage-return path", () => {
		const name = "fixtures/a\rb.ts";
		const text = patch(
			`diff --git ${gitQuoted(`a/${name}`)} ${gitQuoted(`b/${name}`)}`,
			"index 1111111..2222222 100644",
			`--- ${gitQuoted(`a/${name}`)}`,
			`+++ ${gitQuoted(`b/${name}`)}`,
			"@@ -1 +1 @@",
			`-${HOME}`,
			"+gone",
		);
		const gate = gatePatch(text, allow("fixtures/arb.ts", "personal-path"));
		expect(gate.suppressed).toEqual([]);
		expect(gate.hits.map((h) => h.source)).toEqual([name]);
	});

	it("A1: a source path that itself trips a content rule is withheld, in hits and in suppressed", () => {
		const token = ["gh", "p_", "a1B2".repeat(9)].join("");
		const file = `keys/${token}.txt`;
		const text = patch(
			`diff --git a/${file} b/${file}`,
			"index 1111111..2222222 100644",
			`--- a/${file}`,
			`+++ b/${file}`,
			"@@ -1 +1 @@",
			`-${HOME}`,
			"+gone",
		);
		const WITHHELD = "<path withheld: it holds a gate hit>";
		const blocked = gatePatch(text, []);
		expect(blocked.hits.length).toBeGreaterThan(0);
		for (const hit of blocked.hits) expect(hit.source).toBe(WITHHELD);
		expect(JSON.stringify(blocked)).not.toContain(token);
		const quiet = gatePatch(text, allow("keys/**", "personal-path"));
		expect(quiet.suppressed).toEqual([
			{ source: WITHHELD, rule_id: "personal-path", count: 1 },
		]);
		expect(JSON.stringify(quiet)).not.toContain(token);
	});

	it("a hunk line that looks like a header is content, never a header", () => {
		const text = patch(
			"diff --git a/db/q.sql b/db/q.sql",
			"index 1111111..2222222 100644",
			"--- a/db/q.sql",
			"+++ b/db/q.sql",
			"@@ -1,2 +1,2 @@",
			"--- b/.env",
			"+++ b/.env",
			" keep",
		);
		expect(gatePatch(text, [])).toEqual({ hits: [], suppressed: [] });
	});

	it("a quoted header path is read unquoted", () => {
		const text = patch(
			'diff --git "a/my dir/.env" "b/my dir/.env"',
			"new file mode 100644",
			"index 0000000..5555555",
			"--- /dev/null",
			'+++ "b/my dir/.env"',
		);
		expect(gatePatch(text, []).hits.map((h) => [h.line, h.source])).toEqual([
			[1, "my dir/.env"],
			[5, "my dir/.env"],
		]);
	});
});

describe("allowsFinding: the one allow check odin scan and the cross gate share", () => {
	it("needs both the rule and the glob; an unchecked id is never allowed", () => {
		const entries = [
			...allow("tests/*.mjs", "personal-path"),
			...allow("**", "unreadable"),
		];
		expect(allowsFinding(entries, "tests/a.mjs", "personal-path")).toBe(true);
		expect(allowsFinding(entries, "tests/a.mjs", "github-token")).toBe(false);
		expect(allowsFinding(entries, "src/a.mjs", "personal-path")).toBe(false);
		expect(allowsFinding(entries, "src/a.mjs", "unreadable")).toBe(false);
	});
});
