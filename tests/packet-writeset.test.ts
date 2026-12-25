// packet-writeset.test.ts: the write-set a slice's text declares
// (src/packet-writeset-text.ts): which headings open one, and which backticked tokens
// under them are paths. The write-set bounds what a slice may change, so a doubtful
// token stays a path and one left out is named, never dropped silently.

import { describe, expect, it } from "vitest";
import { contractOf, declaredWriteSet } from "../src/packet-writeset.ts";
import {
	headingsHint,
	leftOutNote,
	listedWriteSet,
} from "../src/packet-writeset-text.ts";

const none = () => false;
const of = (text: string) => listedWriteSet(text, none).paths;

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

	it.each([
		"Files that must not change",
		"Files to read first",
		"Allowed paths elsewhere",
	])(
		"`## %s` adds nothing beside a real write-set, before or after it, and is named",
		(title) => {
			const loose = `## ${title}\n\n- \`src/no.ts\`\n`;
			const real = "## Write set\n\n- `src/a.ts`\n";
			for (const text of [`${real}\n${loose}`, `${loose}\n${real}`]) {
				const read = listedWriteSet(text, none);
				expect(read.paths).toEqual(["src/a.ts"]);
				expect(read.skipped).toEqual([title]);
				expect(leftOutNote(read)).toBe(
					`not read as a write-set section: \`${title}\``,
				);
			}
		},
	);

	it("a longer title alone is still read, as the only write-set there is", () => {
		const read = listedWriteSet(
			"## Files this slice changes\n\n- `src/a.ts`\n\n## Files to read first\n\n- `src/no.ts`\n",
			none,
		);
		expect(read.paths).toEqual(["src/a.ts"]);
		expect(read.skipped).toEqual(["Files to read first"]);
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

describe("a labelled write-set list item (odin#70)", () => {
	it("reads the label's wrapped lines and nested bullets, not only its first line", () => {
		const text =
			"## Next Slice\n\n- **Write set**: `a1.py`, `a2.py`, `a3.py`\n  - `a.py`, `b.py`\n    `c.py` (note)\n  - `d.py`\n\n## Notes\n";
		expect(of(text)).toEqual([
			"a.py",
			"a1.py",
			"a2.py",
			"a3.py",
			"b.py",
			"c.py",
			"d.py",
		]);
	});

	it("reads a label with nothing after its colon, across a blank line", () => {
		const text =
			"- **Write set**:\n  - `a.py`\n    `b.py`\n\n  - `c.py`\n- **Risk**: `no.py`\n";
		expect(of(text)).toEqual(["a.py", "b.py", "c.py"]);
	});

	it("stops at the next item, a line as far left as the label, or prose after a blank", () => {
		const text =
			"  - **Write set**: `a.py`\n  - `sibling.py`\n- **Write set**: `b.py`\nAfter `prose.py`\n- **Files**: `c.py`\n\nLater `later.py`\n";
		expect(of(text)).toEqual(["a.py", "b.py", "c.py"]);
	});
});

describe("a labelled write-set item's edges (odin#70)", () => {
	it("a tab indents to the next multiple of 4 columns", () => {
		expect(of("  - **Write set**:\n\t- `a.py`\n  - `sibling.py`\n")).toEqual([
			"a.py",
		]);
	});

	it("skips what a code fence inside the item holds", () => {
		const text =
			"- **Write set**: `a.py`\n  ```text\n  `fenced.py`\n  ```\n  - `b.py`\n";
		expect(of(text)).toEqual(["a.py", "b.py"]);
	});

	it("stops at a heading, even an indented one", () => {
		expect(of("- **Write set**: `a.py`\n  ## Notes\n  `b.py`\n")).toEqual([
			"a.py",
		]);
	});
});

describe("write-set tokens", () => {
	const section = (body: string, tracked: readonly string[] = []) =>
		listedWriteSet(`## Write set\n\n${body}\n`, (t) => tracked.includes(t));

	it("code in prose is left out, and named", () => {
		const read = section(
			"The rule calls `config.load`, `res.json` and `registerProject`.\n\n- `src/a.ts`",
		);
		expect(read.paths).toEqual(["src/a.ts"]);
		expect(read.left).toEqual(["config.load", "registerProject", "res.json"]);
		expect(leftOutNote(read)).toBe(
			"not read as a file: `config.load`, `registerProject`, `res.json` (put each file on its own list item)",
		);
	});

	it.each([
		"go.mod",
		"go.sum",
		"build.gradle.kts",
		"App.csproj",
		"schema.gql",
		"main.zig",
		"package.json",
		"README.md",
		"Dockerfile",
		"Makefile",
		".gitignore",
		"src/a.ts",
		"src/lib/",
		"*.snapshot",
	])("the file `%s` in prose is kept", (path) => {
		const read = section(`Also edit \`${path}\` here.`);
		expect(read.paths).toEqual([path]);
		expect(read.left).toEqual([]);
		expect(leftOutNote(read)).toBe("");
	});

	it.each(["data.weird", "config.load", "res.json", "runner"])(
		"`%s` in prose is kept when git tracks it, else named",
		(path) => {
			const text = `Also edit \`${path}\` here.`;
			expect(section(text, [path])).toMatchObject({ paths: [path], left: [] });
			expect(section(text)).toMatchObject({ paths: [], left: [path] });
		},
	);

	it.each([
		"Dockerfile",
		"Makefile",
		"src/app/[id]/page.tsx",
		"src/app/[...slug]/page.tsx",
		"src/app/(group)/page.tsx",
		"src/routes/$id/index.tsx",
		"src/routes/post.$id.tsx",
		"app.weird",
	])("a list item's `%s` is kept", (path) => {
		expect(section(`- \`${path}\`: the change`)).toMatchObject({
			paths: [path],
			left: [],
		});
	});

	it.each([
		"- `src/base.css` (new): one rule, `:where(:focus-visible)`, drawn inside `<main>`",
		"- `src/base.css`: sets `overflow-wrap: anywhere` (from `sp-s5`)",
		"- `src/base.css`: `load()` calls `pnpm test`",
		"- the `:where` rule in `src/base.css`,\n  and `</main>` after it",
		"| `src/base.css` | the `focus` ring, `margin: 0.5em` |",
		"- **Write set**: `src/base.css`: `load()` is new",
	])("code in the description of an item's file is not named: %s", (body) => {
		const read = section(body);
		expect(read).toMatchObject({ paths: ["src/base.css"], left: [] });
		expect(leftOutNote(read)).toBe("");
	});

	it.each([
		["with a folder", "- `src/a.ts`: also `src/my file.ts`", "src/my file.ts"],
		["with an extension", "- `src/a.ts`: also `my file.ts`", "my file.ts"],
		["next to it, after a comma", "- `src/a.ts`, `runner`", "runner"],
		["next to it, after `and`", "- `src/a.ts` and `runner`: x", "runner"],
	])("a second path in one item is still named, %s", (_, body, left) => {
		expect(section(body)).toMatchObject({ paths: ["src/a.ts"], left: [left] });
	});

	it("a list of names after the file is named whole", () => {
		expect(section("- `src/a.ts`, `runner`, `web`").left).toEqual([
			"runner",
			"web",
		]);
	});

	it("an item that names no file is named, not dropped, beside one that does", () => {
		expect(section("- `src/a.ts`\n- `the parser`").left).toEqual([
			"the parser",
		]);
	});

	it.each([
		["two list markers", "- `app.weird`\n1. `b.odd`", ["app.weird", "b.odd"]],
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
	])("%s keeps a token whatever its extension", (_, body, want) => {
		expect(section(body)).toMatchObject({ paths: want, left: [] });
	});

	it("prose after a list is prose again", () => {
		expect(section("- `src/a.ts`\n\nIt calls `config.load`.").left).toEqual([
			"config.load",
		]);
	});

	it("a token left out in prose but listed elsewhere is not named", () => {
		expect(section("See `app.weird`.\n\n- `app.weird`")).toMatchObject({
			paths: ["app.weird"],
			left: [],
		});
	});

	it("a Test Contract inside the section lists nothing: its pin file stays out of the write-set", () => {
		const text =
			"## Paths\n\n- `src/a.ts`\n\n### Test Contract: s1\n\n- **Behavior B1**: At capacity, an item is rejected.\n  - Example: capacity 2, add C -> failure.\n  - Test: `B1: rejects` -> `tests/a.test.ts`\n- **Behavior P1**: The old order is kept.\n  - Example: [A, B] -> [A, B].\n  - Expected red: none - pin\n  - Test: `P1: keeps order` -> `tests/pin.test.ts`\n\n## Notes\n";
		expect(listedWriteSet(text, none)).toEqual({
			paths: ["src/a.ts"],
			left: [],
			skipped: [],
		});
		const { behaviors, problem } = contractOf(text, "s1");
		expect(problem).toBeUndefined();
		expect(declaredWriteSet(text, behaviors, none).paths).toEqual([
			"src/a.ts",
			"tests/a.test.ts",
		]);
	});
});
