// tests/board-assets.test.mjs — what `odin board`'s page embeds ships with the plugin,
// stays byte for byte as committed, and is credited.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isShippedPath } from "../scripts/dev/smoke-copied-plugin.mjs";
import { boardCss } from "../src/board-style.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIR = "src/board-assets";
const read = (path) => readFileSync(`${ROOT}/${path}`);
const files = readdirSync(`${ROOT}/${DIR}`).sort();
const binary = files.filter((f) => /\.(woff2|webp)$/.test(f));
const git = (...args) =>
	execFileSync("git", args, { cwd: ROOT, encoding: "utf-8" });

describe("board assets", () => {
	it("are all shipped, and the binary ones are marked so in .gitattributes", () => {
		expect(files.every((f) => isShippedPath(`${DIR}/${f}`))).toBe(true);
		expect(binary).toHaveLength(4);
		for (const file of binary)
			expect(git("check-attr", "text", `${DIR}/${file}`)).toMatch(
				/: text: unset\s*$/,
			);
	});

	it("are embedded whole: every font and the picture is in the stylesheet", () => {
		const css = boardCss();
		for (const file of binary)
			expect(css).toContain(read(`${DIR}/${file}`).toString("base64"));
	});

	it("are credited in NOTICE, and the fonts carry their licence", () => {
		const notice = read("NOTICE").toString("utf-8");
		for (const file of binary) expect(notice).toContain(file);
		expect(notice).toContain("Arthur Rackham");
		const licence = read(`${DIR}/OFL.txt`).toString("utf-8");
		expect(licence).toContain("SIL OPEN FONT LICENSE Version 1.1");
		for (const font of ["Shippori Mincho", "Zen Kaku Gothic"])
			expect(licence).toMatch(
				new RegExp(`Copyright \\d{4} The ${font} Project`),
			);
	});
});
