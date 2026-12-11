// packet-writeset.test.ts — the write-set a slice's text declares
// (src/packet-writeset.ts): which headings open one, and which backticked tokens under
// them are paths. The write-set bounds what a slice may change, so a doubtful token
// stays a path and one left out is named, never dropped silently.

import { describe, expect, it } from "vitest";
import {
	declaredWriteSet,
	headingsHint,
	listedWriteSet,
} from "../src/packet-writeset.ts";

const of = (text: string) => declaredWriteSet(text, []);

describe("write-set headings", () => {
	it.each([
		"Paths",
		"Changed paths",
		"Changed files",
		"Changed Files:",
		"Paths (planned)",
		"Files",
		"Write set",
		"Affected source/test paths",
	])("`## %s` opens a write-set", (title) => {
		expect(of(`## ${title}\n\n- \`src/a.ts\`\n`)).toEqual(["src/a.ts"]);
	});

	it.each(["Paths through the code", "Changed paths are tested", "Pathshala"])(
		"`## %s` does not",
		(title) => {
			expect(of(`## ${title}\n\n- \`src/a.ts\`\n`)).toEqual([]);
		},
	);

	it("every matching section counts, so an early `Paths` never hides the `Write set`", () => {
		expect(
			of("## Paths\n\n- `src/a.ts`\n\n## Write set\n\n- `src/b.ts`\n"),
		).toEqual(["src/a.ts", "src/b.ts"]);
	});

	it("the hint lists the accepted headings and those the slice has", () => {
		const hint = headingsHint(
			"# Slice s1\n\n## Touched\n\n- `src/a.ts`\n\n```md\n## Fenced\n```\n",
		);
		expect(hint).toBe(
			"accepted headings: `Write set`, `Files`, `Paths`, `Changed paths`, `Changed files`, `Changes Required`, `Affected paths`, `Affected files`, `Affected source/test paths`, `Allowed paths`, `Allowed files`, `Allowed writes`; headings in the slice: `Slice s1`, `Touched`",
		);
		for (const name of hint.split(";")[0]?.match(/(?<=`)[^`,]+(?=`)/g) ?? [])
			expect(of(`## ${name}\n\n- \`src/a.ts\`\n`)).toEqual(["src/a.ts"]);
		expect(headingsHint("no heading")).toMatch(/headings in the slice: none$/);
	});
});

describe("write-set tokens", () => {
	const section = (body: string) => listedWriteSet(`## Write set\n\n${body}\n`);

	it("a dotted identifier in prose is left out, and named", () => {
		const { paths, ignored } = section(
			"The rule calls `config.load`, `res.json` and `registerProject`.\n\n- `src/a.ts`",
		);
		expect(paths).toEqual(["src/a.ts"]);
		expect(ignored).toEqual(["config.load", "res.json"]);
	});

	it.each([
		[
			"a root file in prose",
			"Also edit `package.json` and `README.md`.",
			["README.md", "package.json"],
		],
		["a dotfile in prose", "Also `.gitignore`.", [".gitignore"]],
		[
			"a path in prose",
			"Edit `src/a.ts` or `src/lib/`.",
			["src/a.ts", "src/lib/"],
		],
		["a glob in prose", "Every `*.snapshot` file.", ["*.snapshot"]],
		[
			"a list item, whatever its extension",
			"- `app.weird`\n1. `b.odd`",
			["app.weird", "b.odd"],
		],
		["a wrapped list item", "- the file\n  `app.weird`", ["app.weird"]],
		[
			"a second paragraph of a list item",
			"- the file\n\n  `app.weird`",
			["app.weird"],
		],
		[
			"a table row",
			"| File | Change |\n| --- | --- |\n| `app.weird` | edit |",
			["app.weird"],
		],
	])("%s is kept", (_, body, want) => {
		const { paths, ignored } = section(body);
		expect(paths).toEqual(want);
		expect(ignored).toEqual([]);
	});

	it("prose after a list is prose again", () => {
		expect(section("- `src/a.ts`\n\nIt calls `config.load`.").ignored).toEqual([
			"config.load",
		]);
	});

	it("a token left out in prose but listed elsewhere is not named", () => {
		const { paths, ignored } = section("See `app.weird`.\n\n- `app.weird`");
		expect(paths).toEqual(["app.weird"]);
		expect(ignored).toEqual([]);
	});
});
