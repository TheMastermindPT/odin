// tests/settings-reference.test.mjs: the `## Settings` section of docs/reference.md
// names every key of `.odin/config.json`, and only those. The keys come from the
// schema object itself (src/config-schema.ts configSchema), so a key added to the
// parser and its schema fails here until the reference names it. A key is the dotted
// path to a leaf, `[]` marking an array of objects (`runners[].match`); the reference
// lists one per table row, backticked, in the first column of the tables under
// `### Common settings` and `### Advanced`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configSchema } from "../src/config-schema.ts";

const REFERENCE = "docs/reference.md";
const START = "## Settings";
const END =
	"<details>\n<summary><b>Requirements and optional tools</b></summary>";

/** The schema nodes a node stands for: its oneOf branches (null left out), else itself. */
const branches = (node) =>
	node.oneOf === undefined
		? [node]
		: node.oneOf.filter((branch) => branch.type !== "null").flatMap(branches);

/** The leaf keys under `node`, each prefixed with `path`. */
const keysOf = (node, path) =>
	branches(node).flatMap((branch) => {
		if (branch.type === "array" && branch.items !== undefined) {
			const items = branches(branch.items);
			return items.some((item) => item.properties !== undefined)
				? keysOf(branch.items, `${path}[]`)
				: [path];
		}
		if (branch.properties === undefined) return [path];
		return Object.entries(branch.properties).flatMap(([key, child]) =>
			keysOf(child, path === "" ? key : `${path}.${key}`),
		);
	});

const schemaKeys = () => [...new Set(keysOf(configSchema(), ""))].sort();

/** The text of the Settings section, from its heading to the requirements block. */
const settingsSection = () => {
	const text = readFileSync(REFERENCE, "utf-8").replaceAll("\r\n", "\n");
	const start = text.indexOf(`\n${START}\n`);
	expect(start, `${REFERENCE} has a ${START} heading`).toBeGreaterThan(-1);
	const end = text.indexOf(END, start);
	expect(end, `${START} ends before the requirements block`).toBeGreaterThan(
		start,
	);
	return text.slice(start, end);
};

const ROW_KEY = /^\| `([^`]+)` \|/;

/** The key of every table row under the two key headings, in order. */
const listedKeys = (section) => {
	const common = section.indexOf("\n### Common settings\n");
	const advanced = section.indexOf("\n### Advanced\n");
	expect(common, "a ### Common settings heading").toBeGreaterThan(-1);
	expect(advanced, "a ### Advanced heading after it").toBeGreaterThan(common);
	return section
		.slice(common)
		.split("\n")
		.flatMap((line) => {
			const match = ROW_KEY.exec(line);
			return match === null ? [] : [match[1]];
		});
};

describe("docs/reference.md Settings: every config key, and only those", () => {
	it("the schema walk finds nested and array keys", () => {
		const keys = schemaKeys();
		for (const key of [
			"version",
			"suite.command",
			"runners[].match",
			"secrets.allow[].rule_id",
			"ratchets[].pattern",
			"review.cross.driver",
		])
			expect(keys, key).toContain(key);
	});

	it("names every key of the schema", () => {
		const listed = new Set(listedKeys(settingsSection()));
		expect(schemaKeys().filter((key) => !listed.has(key))).toEqual([]);
	});

	it("names no key the schema lacks, and none twice", () => {
		const listed = listedKeys(settingsSection());
		const known = new Set(schemaKeys());
		expect(listed.filter((key) => !known.has(key))).toEqual([]);
		expect(listed.filter((key, i) => listed.indexOf(key) !== i)).toEqual([]);
	});
});
