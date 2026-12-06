// no-history-reads.test.mjs: no test reads a commit of this repository's own history.
//
// A published copy of Odin may start from a single commit, so a test that runs
// `git show <revision>:<path>` or `git cat-file` on a fixed revision of the repository
// fails there. A file a test needs from an older revision is frozen under
// tests/fixtures/history/ instead. This guard reads every test and helper for a git
// show or cat-file call given a fixed revision: a hex literal, or a constant holding
// one; and for a hooksAt call that still passes a revision. Nor does a comment, a
// test title or a fixture name pin a revision by id, and no .git-blame-ignore-revs
// lists revisions a published copy cannot resolve. Its own self-checks use made-up
// revisions, so it skips itself.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = join(ROOT, "tests");
// This file holds made-up revisions in its own self-checks.
const SELF = "tests/no-history-reads.test.mjs";

/** Test and helper sources: every .mjs/.ts under tests/ outside tests/fixtures/. */
const sources = () =>
	readdirSync(TESTS, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && /\.(mjs|ts)$/.test(e.name))
		.map((e) =>
			relative(ROOT, join(e.parentPath, e.name)).replaceAll("\\", "/"),
		)
		.filter((path) => !path.startsWith("tests/fixtures/") && path !== SELF);

const HEX = "[0-9a-f]{7,40}";
const GIT_READ = /["'](?:show|cat-file)["']/g;

/** Every fixed-revision history read in `text`, as short descriptions. */
function historyReads(text) {
	const consts = [
		...text.matchAll(
			new RegExp(
				`\\bconst\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*["'\`](${HEX})["'\`]`,
				"g",
			),
		),
	].map((m) => m[1]);
	const hits = [];
	for (const m of text.matchAll(GIT_READ)) {
		const call = text.slice(m.index, m.index + 160);
		if (new RegExp(`["'\`]${HEX}(?::|["'\`])`).test(call))
			hits.push(`${m[0]} with a literal revision`);
		for (const name of consts)
			if (new RegExp(`\\b${name}\\b`).test(call))
				hits.push(`${m[0]} with ${name}, a revision constant`);
	}
	for (const m of text.matchAll(/\bhooksAt\(([^)]*)\)/g))
		if (m[1].includes(",")) hits.push(`hooksAt(${m[1]}) passes a revision`);
	return hits;
}

describe("the history-read check itself", () => {
	it.each([
		['git(["show", "abc1234def:x.mjs"])', "literal revision"],
		[
			'const BASE = "def5678abc";\nexecFileSync("git", ["show", `${BASE}:x`])',
			"BASE",
		],
		['spawnSync("git", ["cat-file", "-p", "1234567abc"])', "literal revision"],
		["hooksAt(ROOT, BASE)", "passes a revision"],
	])("%s is caught", (text, why) => {
		expect(historyReads(text).join("\n")).toContain(why);
	});

	it.each([
		'spawnSync("git", ["show", `HEAD:${path}`])',
		'git(repo, "show", sha)',
		'hooksAt("hooks-before-cycle-events")',
		'const ref = "b460257e1d22bb6abe073f0ad33aa628a268b0ab"; check(ref)',
	])("%s holds", (text) => {
		expect(historyReads(text)).toEqual([]);
	});
});

describe.each(sources())("%s", (path) => {
	it("reads no fixed revision of the repository's history", () => {
		expect(historyReads(readFileSync(join(ROOT, path), "utf-8"))).toEqual([]);
	});
});

/** Comment lines and double-quoted test titles in `text` that pin a revision by id
    ("at <hex>", "since <hex>"): a published copy cannot resolve it. Made-up
    revisions in test data (template strings, fixture text) are not titles. */
const revisionPins = (text) =>
	text
		.split("\n")
		.filter((line) => /^\s*(?:\/\/|\/?\*|(?:name:\s*)?")/.test(line))
		.filter((line) => new RegExp(`\\b(?:at|since) ${HEX}\\b`).test(line))
		.map((line) => line.trim());

describe("revision ids by name", () => {
	it.each([
		["// the names it accepted at abc1234def.", 1],
		['\t\tname: "T7: nothing newly asks since def5678abc, for any reason",', 1],
		['\t\t"B37: unchanged from the probe at 1234567abc, apart from a row",', 1],
		["\t\t`session state: compacted ${at(5)} at abc1234def`,", 0],
		['\tput(dir, "x.log", "red at 1234567abc digest\\n");', 0],
	])("%j pins %i revision", (text, count) => {
		expect(revisionPins(text)).toHaveLength(count);
	});

	it.each(sources())("%s names no revision in a comment or title", (path) => {
		expect(revisionPins(readFileSync(join(ROOT, path), "utf-8"))).toEqual([]);
	});

	it("no fixture under tests/ carries a revision in its file name", () => {
		const named = readdirSync(TESTS, { recursive: true })
			.map(String)
			.filter((name) => new RegExp(`-${HEX}\\.\\w+$`).test(name));
		expect(named).toEqual([]);
	});

	it("there is no .git-blame-ignore-revs: its revisions resolve nowhere in a published copy", () => {
		expect(existsSync(join(ROOT, ".git-blame-ignore-revs"))).toBe(false);
	});
});
