// tests/section-hashes.test.mjs: W4-T2 T2. The text W4-T2 moved into references/
// and templates/ is pinned in full by a golden sha256 per `## ` section
// (docs/baselines/section-hashes.json), so no edit to it slips past the sampled
// prose pins; a changed section fails and names the re-baseline command.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	compareHashes,
	HASHED_FILES,
	hashFiles,
	REBASELINE,
	sectionHashes,
} from "../scripts/dev/section-hashes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "dev", "section-hashes.mjs");
const FIXTURE = join(ROOT, "docs", "baselines", "section-hashes.json");

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempFile = (name, text) => {
	const dir = mkdtempSync(join(tmpdir(), "odin-section-hashes-"));
	dirs.push(dir);
	const file = join(dir, name);
	writeFileSync(file, text);
	return file;
};

const run = (...args) =>
	spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: ROOT,
		encoding: "utf-8",
	});

describe("the committed section-hash fixture", () => {
	it("covers the 20 hashed files across _shared and all three split skills", () => {
		expect(HASHED_FILES).toHaveLength(20);
		expect(HASHED_FILES).toContain(
			"skills/architectural-review/references/slop-map.md",
		);
		for (const group of [
			"_shared",
			"architectural-review",
			"research",
			"discover",
		])
			expect(HASHED_FILES.some((f) => f.startsWith(`skills/${group}/`))).toBe(
				true,
			);
	});

	it("--check passes on the committed fixture", () => {
		const res = run("--check", FIXTURE);
		expect(res.stderr).toBe("");
		expect(JSON.parse(res.stdout)).toEqual({ status: "ok", failures: [] });
		expect(res.status).toBe(0);
	});
});

describe("sectionHashes", () => {
	const TEXT =
		"<!-- head -->\n# Title\n\n## One (Step 1)\n\nbody one\n\n## Two\n\nbody two\n";

	it("hashes the preamble and each `## ` section body, CRLF read as LF", () => {
		const hashes = sectionHashes(TEXT);
		expect(Object.keys(hashes)).toEqual(["(preamble)", "One (Step 1)", "Two"]);
		expect(sectionHashes(TEXT.replace(/\n/g, "\r\n"))).toEqual(hashes);
	});

	it("changes only the hash of the section whose body changed", () => {
		const before = sectionHashes(TEXT);
		const after = sectionHashes(TEXT.replace("body one", "body 1"));
		expect(after["One (Step 1)"]).not.toBe(before["One (Step 1)"]);
		expect(after.Two).toBe(before.Two);
		expect(after["(preamble)"]).toBe(before["(preamble)"]);
	});

	it("keeps a repeated heading apart", () => {
		expect(Object.keys(sectionHashes("## A\nx\n## A\ny\n"))).toEqual([
			"(preamble)",
			"A",
			"A #2",
		]);
	});
});

describe("compareHashes", () => {
	const base = { "f.md": { "(preamble)": "p", A: "a", B: "b" } };

	it("passes an identical fixture", () => {
		expect(compareHashes(structuredClone(base), base)).toEqual([]);
	});

	it.each([
		[
			"a changed section",
			{ "f.md": { "(preamble)": "p", A: "a2", B: "b" } },
			"f.md §A: text changed",
		],
		[
			"a gone section",
			{ "f.md": { "(preamble)": "p", A: "a" } },
			"f.md §B: section is gone",
		],
		[
			"a new section",
			{ "f.md": { "(preamble)": "p", A: "a", B: "b", C: "c" } },
			"f.md §C: new section",
		],
		["a new file", { ...base, "g.md": {} }, "g.md: not in the fixture"],
		["a file no longer hashed", {}, "f.md: in the fixture, no longer hashed"],
	])("fails %s, naming the re-baseline command", (_name, current, why) => {
		const failures = compareHashes(current, base);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain(why);
		expect(failures[0]).toContain(REBASELINE);
	});
});

describe("the command line", () => {
	it("--check fails on a fixture with one changed section and names the command", () => {
		const hashes = hashFiles();
		const [file] = HASHED_FILES;
		const [heading] = Object.keys(hashes[file]);
		hashes[file][heading] = "0".repeat(64);
		const res = run(
			"--check",
			tempFile("fixture.json", JSON.stringify(hashes)),
		);
		expect(res.status).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("fail");
		expect(out.failures).toEqual([
			expect.stringContaining(`${file} §${heading}: text changed`),
		]);
		expect(out.failures[0]).toContain(REBASELINE);
	});

	it("--check on an unreadable fixture is a broken call, never a pass", () => {
		const res = run("--check", join(tmpdir(), "odin-no-such-fixture.json"));
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/^section-hashes: broken: /);
	});

	it("a bad option is a broken call", () => {
		const res = run("--frob");
		expect(res.status).toBe(2);
		expect(res.stderr).toMatch(/usage: section-hashes\.mjs/);
	});
});
