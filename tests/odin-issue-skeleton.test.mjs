// tests/odin-issue-skeleton.test.mjs — the regression skeleton's repro comment (W3a
// S5c-6). The repro is drafted text, kept as `//` comment lines; every character
// JavaScript ends a line on (LF, CR, U+2028, U+2029) starts a new comment line, so no
// part of the repro can run as code.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { skeletonSection } from "../skills/_shared/odin-issue-skeleton.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** `code` written as a module in a fresh folder; returns its path. */
const moduleFile = (code) => {
	const dir = mkdtempSync(join(tmpdir(), "odin-skeleton-"));
	dirs.push(dir);
	const file = join(dir, "skeleton.mjs");
	writeFileSync(file, code);
	return file;
};

const node = (...args) =>
	spawnSync(process.execPath, args, { encoding: "utf-8" });

/** The skeleton's code for a draft whose repro is `repro`. */
const skeletonOf = (repro) => {
	const section = skeletonSection({
		title: "t",
		component: "lane.mjs",
		command: "node x.mjs",
		files: "src/a.ts",
		diagnostic: "lane: broken",
		repro,
	});
	return section.match(/\n(~{3,})js\n([\s\S]*?)\n\1\n/)?.[2];
};

/** The skeleton's repro comment block, from its heading to the blank line after it. */
const reproBlock = (code) => {
	const lines = code.split("\n");
	const from = lines.indexOf("// Repro, as drafted:");
	const to = lines.indexOf("", from);
	return lines.slice(from, to).join("\n");
};

describe("the skeleton's repro stays inside its comment (S5c-6)", () => {
	it.each([
		["a lone CR", 'step one\rconsole.log("RAN")'],
		["U+2028", 'step one\u2028console.log("RAN")'],
		["U+2029", 'step one\u2029console.log("RAN")'],
		["CRLF", 'step one\r\nconsole.log("RAN")'],
	])("%s never runs as code", (_name, repro) => {
		const code = skeletonOf(repro);
		expect(code).toBeDefined();
		const check = node("--check", moduleFile(code));
		expect(check.stderr).toBe("");
		expect(check.status).toBe(0);
		const run = node(moduleFile(reproBlock(code)));
		expect(run.stderr).toBe("");
		expect(run.stdout).not.toContain("RAN");
		expect(run.status).toBe(0);
		expect(reproBlock(code)).toBe(
			'// Repro, as drafted:\n// step one\n// console.log("RAN")',
		);
	});

	it("a breakout attempt after a U+2028 is still valid JavaScript", () => {
		const code = skeletonOf("step one\u2028}); process.exit(42); ({");
		const check = node("--check", moduleFile(code));
		expect(check.stderr).toBe("");
		expect(check.status).toBe(0);
	});
});
