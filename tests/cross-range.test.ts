// cross-range.test.ts — the range packet `odin cross run --role review --base` builds
// when no --packet is given, from its facts: the commits capped at 200 and the changed
// files at 500, each with a count of the rest, and the empty cases.

import { describe, expect, it } from "vitest";
import { rangePacketText } from "../src/cross-range.ts";
import { NO_RULE_FILES } from "../src/packet-rules.ts";

const BASE = "a".repeat(40);
const REV = "b".repeat(40);

const facts = (commits: number, changed: number) => ({
	base: BASE,
	rev: REV,
	commits: Array.from({ length: commits }, (_, i) => `c${i} commit ${i}`),
	changed: Array.from({ length: changed }, (_, i) => ({
		line: `M src/f${i}.ts`,
		paths: [`src/f${i}.ts`],
	})),
	rules: [],
});

const textOf = (commits: number, changed: number) =>
	rangePacketText(facts(commits, changed)).text;

const bulletsUnder = (text: string, heading: string): string[] => {
	const start = text.indexOf(`## ${heading}`);
	const end = text.indexOf("\n## ", start + 1);
	return text
		.slice(start, end)
		.split("\n")
		.filter((line) => line.startsWith("- "));
};

describe("rangePacketText", () => {
	it("caps the commits at 200 and the changed files at 500, counting the rest", () => {
		const text = textOf(205, 503);
		const commits = bulletsUnder(text, "Commits");
		expect(commits).toHaveLength(201);
		expect(commits[199]).toBe("- c199 commit 199");
		expect(commits[200]).toBe("- … 5 more");
		const files = bulletsUnder(text, "Changed files");
		expect(files).toHaveLength(501);
		expect(files[499]).toBe("- M src/f499.ts");
		expect(files[500]).toBe("- … 3 more");
	});

	it("G6: listed maps each shown changed-files line to its paths, the more line not listed", () => {
		const { text, listed } = rangePacketText(facts(3, 502));
		const lines = text.split("\n");
		expect(listed.size).toBe(500);
		for (const [line, paths] of listed)
			expect(lines[line - 1]).toBe(`- M ${paths[0]}`);
		expect([...listed.values()][0]).toEqual(["src/f0.ts"]);
	});

	it("at the caps exactly, nothing is counted as more", () => {
		const text = textOf(200, 500);
		expect(bulletsUnder(text, "Commits")).toHaveLength(200);
		expect(bulletsUnder(text, "Changed files")).toHaveLength(500);
		expect(text).not.toContain("more");
	});

	it("an empty range says none, and no rule file says so the way odin packet does", () => {
		const text = textOf(0, 0);
		expect(bulletsUnder(text, "Commits")).toEqual(["- none"]);
		expect(bulletsUnder(text, "Changed files")).toEqual(["- none"]);
		expect(text).toContain(`- ${NO_RULE_FILES}`);
		expect(text.startsWith(`# Review of aaaaaaa..bbbbbbb\n`)).toBe(true);
	});
});
