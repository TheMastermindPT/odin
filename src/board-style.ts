// board-style.ts — the stylesheet of `odin board`'s HTML page with its three fonts and its
// one picture embedded, so the page is one file that asks for nothing. They are read
// from board-assets/ (shipped with the plugin; credits in NOTICE, the fonts' licence in
// board-assets/OFL.txt) when a page is rendered. No value of the board is ever placed in it.

import { readFileSync } from "node:fs";

const asset = (name: string): Buffer =>
	readFileSync(new URL(`./board-assets/${name}`, import.meta.url));

const embedded = (name: string, type: string): string =>
	`url(data:${type};base64,${asset(name).toString("base64")})`;

const font = (family: string, weight: number, file: string): string =>
	`@font-face{font-family:"${family}";font-weight:${weight};src:${embedded(file, "font/woff2")} format("woff2")}\n`;

/** The fonts and the picture, as CSS. */
const embeds = (): string[] => [
	font("Odin Serif", 400, "shippori-mincho-400.woff2"),
	font("Odin Sans", 400, "zen-kaku-gothic-new-400.woff2"),
	font("Odin Sans", 500, "zen-kaku-gothic-new-500.woff2"),
	`:root{--odin-figure:${embedded("odin.webp", "image/webp")}}\n`,
];

/** The whole stylesheet; `inline`, without what it embeds (the system's fonts then). */
export const boardCss = (inline = false): string =>
	[
		...(inline ? [] : embeds()),
		asset("board.css").toString("utf-8").replaceAll("\r\n", "\n"),
	].join("");
