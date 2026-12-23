// tests/helpers/maps.mjs — fixtures shared by the `odin map check` and `odin board`
// tests (W3c S4a): effort-map files under `docs/maps/`, their one `odin-map` JSON block,
// and in-process calls of both commands.

import { runCli } from "../../src/cli.ts";
import { put } from "./status.mjs";

/** One map item: a todo slice with no dependencies, `extra` laid over it. */
export const item = (id, extra = {}) => ({
	id,
	title: `Item ${id}`,
	kind: "slice",
	status: "todo",
	depends_on: [],
	...extra,
});

/** A whole map object for `effort` holding `items`, `extra` laid over it. */
export const mapOf = (effort, items, extra = {}) => ({
	schema_version: 1,
	effort,
	title: `Effort ${effort}`,
	updated: "2026-11-27T10:00:00Z",
	items,
	...extra,
});

/** A map file's text: `prose`, then the map as one fenced `odin-map` block. */
export const mapText = (
	map,
	prose = "# Effort map\n\nWhy this effort exists.\n",
) => `${prose}\n\`\`\`odin-map\n${JSON.stringify(map, null, 2)}\n\`\`\`\n`;

/** Writes `docs/maps/<name>.md` under `dir` holding `map` (or raw `text`). */
export const putMap = (dir, name, mapOrText) =>
	put(
		dir,
		`docs/maps/${name}.md`,
		typeof mapOrText === "string" ? mapOrText : mapText(mapOrText),
	);

const SAMPLE = mapText(mapOf("x", [item("a")]));

/** Files Odin does not read as a map that may hide one: `[what, text]`. */
export const DAMAGED_MAPS = [
	["a map saved as UTF-16", Buffer.from(SAMPLE, "utf16le")],
	["a block renamed yaml", SAMPLE.replace("odin-map", "yaml")],
	["a block renamed js", SAMPLE.replace("odin-map", "js")],
	["a block renamed map", SAMPLE.replace("odin-map", "map")],
	["a YAML block of items", "# Road\n\n```yaml\n- depends_on: [b]\n```\n"],
	[
		"a markdown block never closed that took the map in",
		`\`\`\`markdown\nx\n${SAMPLE.replace("odin-map", "yaml")}`,
	],
	[
		"a map with no block marks",
		SAMPLE.replace("```odin-map", "").replace('"effort"', '"name"'),
	],
	["a file cut off in the block's opening line", "# Road\n\n```odin-"],
	["a file cut off in the block's first marks", "# Road\n\n``"],
	["an empty file", ""],
	["a file of blank lines", "\n \n"],
];

/** Ordinary pages about maps, which hide nothing: `[what, text]`. */
export const PLAIN_PAGES = [
	["a page of prose", "# no map block here\n"],
	[
		"a README with an example map",
		`# Maps\n\nLike this:\n\n\`\`\`\`markdown\n${SAMPLE}\`\`\`\`\n`,
	],
	[
		"a README with an example item in a short md block",
		'# Maps\n\n```md\n{ "depends_on": ["a"] }\n```\n',
	],
	["a README naming a key", "# Maps\n\nSet depends_on: to an item.\n"],
	["a page whose frontmatter has a kind", "---\nkind: task\n---\n# Level 1\n"],
];

const call = (cwd, argv) => {
	const { text, exitCode } = runCli(argv, { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

/** `odin map check ...args` run in-process in `cwd`. */
export const mapCheck = (cwd, args = []) =>
	call(cwd, ["map", "check", ...args]);

/** `odin map plan ...args` run in-process in `cwd` (JSON output only). */
export const mapPlan = (cwd, args = []) => call(cwd, ["map", "plan", ...args]);

/** `odin board ...args` run in-process in `cwd`. */
export const board = (cwd, args = []) => call(cwd, ["board", ...args]);
