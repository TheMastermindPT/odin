// map-writeback.ts — `odin map publish --apply` writes each created issue's number back
// into the map (W3c S4c), into the one `odin-map` block only. The block is found by
// fences.mjs parseFences (its opening and closing line numbers); every line outside
// it, prose and other fences, is kept byte for byte, line endings included. Inside, the
// block's JSON is rewritten (two-space indent, the opener line's line ending) with
// `issue: <n>` set on each named item. Pure: text in, text out; map-publish.ts renames
// it into place atomically and checks the result.

import { parseFences } from "../skills/_shared/fences.mjs";

/** `text` with `issues` (item id to issue number) set in its `odin-map` block; throws
    when there is not exactly one block to rewrite. */
export const withIssues = (
	text: string,
	issues: ReadonlyMap<string, number>,
): string => {
	const blocks = parseFences(text).fences.filter((f) => f.lang === "odin-map");
	const [block] = blocks;
	if (block === undefined || blocks.length !== 1)
		throw new Error(
			"map publish: expected exactly one odin-map block to write back",
		);
	const lines = text.split(/(?<=\n)/);
	const opener = lines[block.start - 1] ?? "";
	const eol = opener.endsWith("\r\n") ? "\r\n" : "\n";
	const value = JSON.parse(block.lines.join("\n"));
	for (const item of value.items as { id: string; issue?: number }[]) {
		const n = issues.get(item.id);
		if (n !== undefined) item.issue = n;
	}
	const json = JSON.stringify(value, null, 2)
		.split("\n")
		.map((line) => `${line}${eol}`);
	return [
		...lines.slice(0, block.start),
		...json,
		...lines.slice(block.end - 1),
	].join("");
};
