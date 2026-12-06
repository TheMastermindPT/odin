// lesson-guidance.test.ts: src/lesson-guidance.ts, where an active lesson's note lives
// and how a guidance file is read for it (Graduate-to-Rule S2, R5). The guidance file
// comes from `guidance.mode`: inline `<folder>/AGENTS.md` (root `AGENTS.md`), shadow
// `.odin/guidance/<folder>/architecture.md` (root `.odin/guidance/architecture.md`). A
// note counts only as the `<!-- odin-lesson: <id> -->` marker inside a CLOSED
// `<important if="...">` ... `</important>` block, never inside a code fence. The budget
// counts non-blank lines outside closed blocks (the tags themselves never count); an
// unclosed block counts as normal lines. Seams: the pure functions and temp folders.

import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, type TestContext } from "vitest";
import {
	GUIDANCE_BUDGET,
	guidancePathOf,
	readGuidance,
	scanGuidance,
} from "../src/lesson-guidance.ts";

/** A link at `path` to the folder `target`: a junction on Windows. Skips when the
    OS refuses. */
const link = (ctx: TestContext, target: string, path: string): void => {
	try {
		symlinkSync(target, path, "junction");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EPERM" || code === "EACCES")
			ctx.skip(`cannot create a link here (${code})`);
		throw error;
	}
};

const lines = (...parts: string[]) => `${parts.join("\n")}\n`;
const OPEN = '<important if="you add a handler">';
const CLOSE = "</important>";
const MARK = "<!-- odin-lesson: no-fs -->";

describe("guidancePathOf: both modes, the root included", () => {
	it.each([
		["inline", "src/handlers", "src/handlers/AGENTS.md"],
		["inline", ".", "AGENTS.md"],
		["shadow", "src/handlers", ".odin/guidance/src/handlers/architecture.md"],
		["shadow", ".", ".odin/guidance/architecture.md"],
	] as const)("%s %s -> %s", (mode, folder, path) => {
		expect(guidancePathOf(folder, mode)).toBe(path);
	});
});

describe("scanGuidance: marker matching", () => {
	it("a marker inside a closed block is the note", () => {
		const scan = scanGuidance(
			lines("# Handlers", OPEN, MARK, "Use the store.", CLOSE),
		);
		expect([...scan.notes]).toEqual(["no-fs"]);
	});

	it("a note without the marker does not count", () => {
		const scan = scanGuidance(lines(OPEN, "Handlers never call fs.", CLOSE));
		expect(scan.notes.size).toBe(0);
	});

	it("a marker outside any block does not count", () => {
		const scan = scanGuidance(lines("# Handlers", MARK, OPEN, "x", CLOSE));
		expect(scan.notes.size).toBe(0);
	});

	it("a marker inside an unclosed block does not count", () => {
		const scan = scanGuidance(lines("# Handlers", OPEN, MARK, "x"));
		expect(scan.notes.size).toBe(0);
	});

	it("a marker in a block shown inside a code fence does not count", () => {
		const scan = scanGuidance(lines("```md", OPEN, MARK, CLOSE, "```", "text"));
		expect(scan.notes.size).toBe(0);
	});

	it("reads CRLF and indented tags like LF ones", () => {
		const scan = scanGuidance(`  ${OPEN}\r\n${MARK}\r\n  ${CLOSE}\r\n`);
		expect([...scan.notes]).toEqual(["no-fs"]);
	});
});

describe("scanGuidance: the budget count", () => {
	it("counts non-blank lines outside closed blocks, never the tags", () => {
		const scan = scanGuidance(
			lines("# A", "", "one", OPEN, "in", "in", CLOSE, "two"),
		);
		expect(scan.lines).toBe(3);
	});

	it("an unclosed block counts as normal lines, its open tag included", () => {
		expect(scanGuidance(lines("# A", OPEN, "x", "y")).lines).toBe(4);
	});

	it("tags inside a fence are text: the fence lines count, no block opens", () => {
		expect(scanGuidance(lines("```", OPEN, "x", CLOSE, "```")).lines).toBe(5);
	});

	it("the budget is 100", () => {
		expect(GUIDANCE_BUDGET).toBe(100);
	});
});

describe("scanGuidance: fences as fences.mjs reads them (G1)", () => {
	const F = "```";
	it.each([
		[
			"a line with an info string inside a fence is content, not a closer",
			[F, `${F}bash`, OPEN, MARK, CLOSE, F],
			[],
			6,
		],
		[
			"a backtick run with a backtick in its info string opens no fence",
			[`${F}bash${F}`, OPEN, MARK, CLOSE],
			["no-fs"],
			1,
		],
		[
			"a fence indented 4 spaces is no fence",
			[OPEN, MARK, `    ${F}`, CLOSE],
			["no-fs"],
			0,
		],
	])("%s", (_, parts, notes, count) => {
		const scan = scanGuidance(lines(...parts));
		expect([...scan.notes]).toEqual(notes);
		expect(scan.lines).toBe(count);
	});
});

describe("scanGuidance: block structure (G2)", () => {
	const F = "```";
	it.each([
		["one closed block", [OPEN, MARK, CLOSE], ["no-fs"], 0],
		["a block unclosed at the end of the file", [OPEN, MARK, "x"], [], 3],
		[
			"a second open tag ends the first block unclosed: its lines count, its marker does not",
			[OPEN, MARK, "x", OPEN, "y", CLOSE],
			[],
			3,
		],
		[
			"the later close closes the SECOND block, so a marker there is a note",
			[OPEN, "x", OPEN, MARK, CLOSE],
			["no-fs"],
			2,
		],
		[
			"a nested open tag: the outer block is unclosed, the extra close a stray line",
			[OPEN, MARK, OPEN, "y", CLOSE, CLOSE],
			[],
			3,
		],
		["a stray close outside any block is one normal line", ["a", CLOSE], [], 2],
		["fenced tags outside a block are text", [F, OPEN, MARK, CLOSE, F], [], 5],
		[
			"a fenced close inside an open block does not close it",
			[OPEN, MARK, F, CLOSE, F, CLOSE],
			["no-fs"],
			0,
		],
	])("%s", (_, parts, notes, count) => {
		const scan = scanGuidance(lines(...parts));
		expect([...scan.notes]).toEqual(notes);
		expect(scan.lines).toBe(count);
	});
});

describe("readGuidance: path safety", () => {
	const made: string[] = [];
	afterEach(() => {
		for (const dir of made.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});
	const root = () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-lesson-guidance-"));
		made.push(dir);
		mkdirSync(join(dir, "src", "real"), { recursive: true });
		writeFileSync(join(dir, "src", "real", "AGENTS.md"), "# Real\n");
		return dir;
	};

	it("reads a file and says null for one that is not there", () => {
		const dir = root();
		expect(readGuidance(dir, "src/real/AGENTS.md")).toBe("# Real\n");
		expect(readGuidance(dir, "src/gone/AGENTS.md")).toBeNull();
	});

	it("refuses a linked guidance folder", (ctx) => {
		const dir = root();
		link(ctx, join(dir, "src", "real"), join(dir, "src", "alias"));
		expect(() => readGuidance(dir, "src/alias/AGENTS.md")).toThrow(
			/alias is a link, never followed/,
		);
	});

	it("refuses a guidance file that is itself a link", (ctx) => {
		const dir = root();
		link(ctx, join(dir, "src", "real"), join(dir, "src", "AGENTS.md"));
		expect(() => readGuidance(dir, "src/AGENTS.md")).toThrow(
			/AGENTS.md is a link, never followed/,
		);
	});

	it("a folder where the file should be cannot be read: never a missing note", () => {
		const dir = root();
		mkdirSync(join(dir, "src", "real", "x", "AGENTS.md"), { recursive: true });
		expect(() => readGuidance(dir, "src/real/x/AGENTS.md")).toThrow(
			/src\/real\/x\/AGENTS.md: cannot be read \(EISDIR\)/,
		);
	});
});
