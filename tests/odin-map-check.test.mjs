// tests/odin-map-check.test.mjs — `odin map check [<effort>]` (W3c S4a M1, M2): each
// `docs/maps/<effort>.md` holds exactly one fenced `odin-map` JSON block (prose around it
// ignored) under a strict schema; a broken map (cycle, missing or escaping ref,
// duplicate id or issue, effort not the file name, ...) is exit 2, a `done` item that
// depends on a not-done one is `uncertain` (exit 0), and a valid set is `acceptable`.

import { mkdirSync, symlinkSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { danglingLink } from "./helpers/dangling-link.mjs";
import {
	DAMAGED_MAPS,
	item,
	mapCheck,
	mapOf,
	mapText,
	PLAIN_PAGES,
	putMap,
} from "./helpers/maps.mjs";
import { initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-map-check-");
afterEach(clean);

const repo = () => initRepo(`${temp()}/r`);

/** The envelope of a broken check, after asserting it is one. */
const broken = (cwd, args) => {
	const { exitCode, envelope } = mapCheck(cwd, args);
	expect(exitCode).toBe(2);
	expect(envelope).toMatchObject({
		status: "broken",
		verdict: "broken",
		data: null,
	});
	return envelope;
};

const said = (envelope, pattern) =>
	expect(envelope.diagnostics.join("\n")).toMatch(pattern);

describe("odin map check: broken maps", () => {
	it(
		"pin 1: a cycle a -> b -> a is broken, naming the cycle; a self-dependency too",
		() => {
			const dir = repo();
			putMap(
				dir,
				"loop",
				mapOf("loop", [
					item("a", { depends_on: ["b"] }),
					item("b", { depends_on: ["a"] }),
				]),
			);
			said(broken(dir), /docs\/maps\/loop\.md: .*cycle a -> b -> a/);
			putMap(dir, "loop", mapOf("loop", [item("a", { depends_on: ["a"] })]));
			said(broken(dir, ["loop"]), /cycle a -> a/);
			putMap(
				dir,
				"loop",
				mapOf("loop", [
					item("a", { depends_on: ["b"] }),
					item("b", { depends_on: ["c"] }),
					item("c", { depends_on: ["a"] }),
				]),
			);
			said(broken(dir), /cycle a -> b -> c -> a/);
		},
		TIMEOUT,
	);

	it(
		"pin 2: a ref to a missing file is broken; one that exists is fine",
		() => {
			const dir = repo();
			put(dir, "docs/spec/here.md", "# here\n");
			putMap(
				dir,
				"refs",
				mapOf("refs", [
					item("a", { ref: "docs/spec/here.md" }),
					item("b", { ref: "docs/spec/gone.md" }),
				]),
			);
			const envelope = broken(dir);
			said(envelope, /item b: ref docs\/spec\/gone\.md: no such file/);
			expect(envelope.diagnostics.join("\n")).not.toMatch(/here\.md/);
		},
		TIMEOUT,
	);

	it(
		"pin 8: an effort that is not the file name is broken",
		() => {
			const dir = repo();
			putMap(dir, "alpha", mapOf("beta", [item("a")]));
			said(
				broken(dir),
				/docs\/maps\/alpha\.md: effort beta is not the file name alpha/,
			);
		},
		TIMEOUT,
	);

	it(
		"pin 9: a duplicate issue number is broken; a duplicate id too",
		() => {
			const dir = repo();
			putMap(
				dir,
				"dup",
				mapOf("dup", [
					item("a", { issue: 7 }),
					item("b", { issue: 7 }),
					item("b"),
				]),
			);
			const envelope = broken(dir);
			said(envelope, /issue 7 is used by a and b/);
			said(envelope, /duplicate id b/);
		},
		TIMEOUT,
	);

	it(
		"pin 10: a ref that escapes the repository, by .. or through a link, is broken",
		(context) => {
			const dir = temp();
			const root = initRepo(`${dir}/r`);
			put(dir, "outside/secret.md", "# outside\n");
			try {
				symlinkSync(`${dir}/outside`, `${root}/docs-link`, "junction");
			} catch (error) {
				if (error?.code === "EPERM" || error?.code === "EACCES")
					return context.skip(`cannot create a link here (${error.code})`);
				throw error;
			}
			putMap(
				root,
				"esc",
				mapOf("esc", [item("a", { ref: "docs-link/secret.md" })]),
			);
			said(
				broken(root),
				/item a: ref docs-link\/secret\.md escapes the repository/,
			);
			putMap(
				root,
				"esc",
				mapOf("esc", [item("a", { ref: "../outside/secret.md" })]),
			);
			said(
				broken(root),
				/item a: ref \.\.\/outside\/secret\.md escapes the repository/,
			);
			putMap(
				root,
				"esc",
				mapOf("esc", [item("a", { ref: `${dir}/outside/secret.md` })]),
			);
			said(broken(root), /item a: ref .* is not a repository path/);
		},
		TIMEOUT,
	);

	it(
		"unknown keys, an unknown dependency, a bad enum, a bad date and a bad issue are each broken",
		() => {
			const dir = repo();
			putMap(
				dir,
				"strict",
				mapOf(
					"strict",
					[
						item("a", { depends_on: ["zz"], color: "red" }),
						item("b", { kind: "story", status: "wip", owner: "bot" }),
						item("c", { issue: 0 }),
					],
					{ updated: "yesterday", extra: true },
				),
			);
			const envelope = broken(dir);
			for (const pattern of [
				/unknown key extra/,
				/updated is not an ISO date/,
				/item a: unknown key color/,
				/item a: depends on unknown id zz/,
				/item b: kind must be one of epic, slice, task/,
				/item b: status must be one of todo, doing, review, blocked, done/,
				/item b: owner must be one of human, lead, worker or null/,
				/item c: issue must be a positive integer/,
			])
				said(envelope, pattern);
		},
		TIMEOUT,
	);

	it(
		"no block, two blocks, an unterminated block and invalid JSON are each broken",
		() => {
			const dir = repo();
			putMap(dir, "none", "# Just prose\n\n```json\n{}\n```\n");
			said(broken(dir, ["none"]), /no odin-map block/);
			const one = mapText(mapOf("two", [item("a")]));
			putMap(dir, "none", mapText(mapOf("none", [item("a")])));
			putMap(dir, "two", `${one}\n${one}`);
			said(broken(dir, ["two"]), /2 odin-map blocks, expected exactly one/);
			putMap(dir, "two", mapText(mapOf("two", [item("a")])));
			putMap(dir, "open", "# Open\n\n```odin-map\n{\n");
			said(broken(dir, ["open"]), /unterminated odin-map block at line 3/);
			putMap(dir, "open", "```odin-map\n{ not json }\n```\n");
			said(broken(dir, ["open"]), /odin-map block is not JSON/);
		},
		TIMEOUT,
	);

	it(
		"a named effort with no map file, or a malformed effort name, is broken",
		() => {
			const dir = repo();
			said(broken(dir, ["ghost"]), /docs\/maps\/ghost\.md: no such map/);
			said(broken(dir, ["../x"]), /effort \.\.\/x must match/);
		},
		TIMEOUT,
	);

	it(
		"an unlistable docs/maps (a dangling link, or a file) is broken, never 0 maps",
		(context) => {
			const dir = repo();
			put(dir, "docs/maps", "not a folder");
			said(broken(dir), /docs\/maps: not a folder/);
			const other = repo();
			const why = danglingLink(`${other}/docs/maps`);
			if (why) return context.skip(why);
			said(broken(other), /docs\/maps: /);
		},
		TIMEOUT,
	);
});

describe("odin map check: files in docs/maps/ that are no map", () => {
	const block = mapText(mapOf("x", [item("a")]));
	const fence = "```";

	it(
		"a README or a game level is named in a note and blocks nothing; asked for by name, it is broken",
		() => {
			const dir = repo();
			putMap(dir, "level1", '# Level 1\n\n```json\n{ "items": [] }\n```\n');
			putMap(dir, "README", "# Maps\n\nEach map has an `odin-map` block.\n");
			const notes = ["README", "level1"].map(
				(name) => `docs/maps/${name}.md: not read as a map (no odin-map block)`,
			);
			const none = mapCheck(dir);
			expect(none.exitCode, JSON.stringify(none.envelope)).toBe(0);
			expect(none.envelope).toMatchObject({
				verdict: "acceptable",
				data: { maps: [] },
				diagnostics: notes,
			});
			putMap(dir, "real", mapOf("real", [item("a")]));
			const { envelope } = mapCheck(dir);
			expect(envelope).toMatchObject({
				verdict: "acceptable",
				diagnostics: notes,
			});
			expect(envelope.data.maps.map((m) => m.effort)).toEqual(["real"]);
			said(broken(dir, ["README"]), /README\.md: no odin-map block/);
			putMap(dir, "real", "```odin-map\n{");
			said(broken(dir), /README\.md: not read as a map/);
		},
		TIMEOUT,
	);

	it.each(PLAIN_PAGES)(
		"%s is a note and nothing to look at",
		(_name, text) => {
			const dir = repo();
			putMap(dir, "README", text);
			expect(mapCheck(dir).envelope).toMatchObject({
				verdict: "acceptable",
				diagnostics: [
					"docs/maps/README.md: not read as a map (no odin-map block)",
				],
			});
		},
		TIMEOUT,
	);

	it.each(DAMAGED_MAPS)(
		"%s is no map Odin reads: named as one that may be damaged, never acceptable",
		(_name, text) => {
			const dir = repo();
			put(dir, "docs/maps/x.md", text);
			const { exitCode, envelope } = mapCheck(dir);
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.summary).toContain("may be a damaged map");
			said(envelope, /docs\/maps\/x\.md: not read as a map, but it may be one/);
		},
		TIMEOUT,
	);

	it.each([
		["an odin-map block that never closes", "```odin-map\n{\n"],
		["an odin-map block that is not JSON", "```odin-map\n{ nope }\n```\n"],
		["a fence left open before the block", `${fence}js\nlet a;\n${block}`],
		["a misspelt block name", block.replace("odin-map", "odin_map")],
		["a block renamed json", block.replace("odin-map", "json")],
		["a block that lost its opening line", block.replace("```odin-map", "")],
		["an indented block", block.replace("```odin-map", "     ```odin-map")],
	])(
		"%s still means to be a map: broken, never left out",
		(_name, text) => {
			const dir = repo();
			putMap(dir, "x", text);
			said(broken(dir), /docs\/maps\/x\.md: /);
		},
		TIMEOUT,
	);
});

describe("odin map check: acceptable and uncertain", () => {
	it(
		"pin 3: a done item that depends on a todo one is uncertain (exit 0), naming both",
		() => {
			const dir = repo();
			putMap(
				dir,
				"order",
				mapOf("order", [
					item("a"),
					item("b", { status: "done", depends_on: ["a"] }),
				]),
			);
			const { exitCode, envelope } = mapCheck(dir);
			expect(exitCode).toBe(0);
			expect(envelope).toMatchObject({ status: "ok", verdict: "uncertain" });
			expect(envelope.data.maps).toEqual([
				expect.objectContaining({
					effort: "order",
					path: "docs/maps/order.md",
					state: "uncertain",
				}),
			]);
			said(envelope, /item b is done but depends on a \(todo\)/);
		},
		TIMEOUT,
	);

	it(
		"pin 7: prose plus one block: only the block is read (fences in the prose, a nested example, inline mentions)",
		() => {
			const dir = repo();
			const map = mapOf("prose", [
				item("a", { status: "done" }),
				item("b", {
					depends_on: ["a"],
					owner: null,
					needs: { a: "the parser" },
				}),
			]);
			const prose = [
				"# Prose effort",
				"",
				'It mentions `"status": "bogus"` and ```odin-map inline.',
				"",
				"````markdown",
				"```odin-map",
				'{ "schema_version": 9 }',
				"```",
				"````",
				"",
				"```json",
				'{ "effort": "other" }',
				"```",
				"",
			].join("\n");
			putMap(dir, "prose", `${mapText(map, prose)}\nTrailing prose.\n`);
			const { exitCode, envelope } = mapCheck(dir, ["prose"]);
			expect(exitCode).toBe(0);
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.data.maps).toEqual([
				{
					effort: "prose",
					path: "docs/maps/prose.md",
					items: map.items,
					state: "acceptable",
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"with no maps it is acceptable with an empty list; every map is checked when no effort is named",
		() => {
			const dir = repo();
			const none = mapCheck(dir);
			expect(none.exitCode).toBe(0);
			expect(none.envelope).toMatchObject({
				verdict: "acceptable",
				data: { maps: [] },
			});
			mkdirSync(`${dir}/docs/maps`, { recursive: true });
			expect(mapCheck(dir).envelope.data.maps).toEqual([]);
			putMap(dir, "one", mapOf("one", [item("a")]));
			putMap(dir, "two", mapOf("two", [item("a")]));
			const both = mapCheck(dir).envelope;
			expect(both.data.maps.map((m) => m.effort)).toEqual(["one", "two"]);
			putMap(dir, "two", mapOf("two", [item("a", { depends_on: ["a"] })]));
			said(broken(dir), /docs\/maps\/two\.md/);
			expect(mapCheck(dir, ["one"]).envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a call without the check subcommand, or with two efforts, is broken",
		() => {
			const dir = repo();
			for (const argv of [
				["map"],
				["map", "sync"],
				["map", "check", "a", "b"],
			]) {
				const { text, exitCode } = runCli(argv, { cwd: dir });
				expect(exitCode).toBe(2);
				expect(JSON.parse(text)).toMatchObject({
					command: "map",
					status: "broken",
				});
			}
		},
		TIMEOUT,
	);
});
