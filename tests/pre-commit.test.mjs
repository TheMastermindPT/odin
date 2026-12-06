// tests/pre-commit.test.mjs — the pre-commit hook runs only the checks the staged files
// need (scripts/git-hooks/pre-commit.mjs).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checksFor, stagedFiles } from "../scripts/git-hooks/pre-commit.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";

const names = (files) => checksFor(files).map((check) => check.name);

describe("checksFor", () => {
	it("runs nothing when nothing is staged", () => {
		expect(names([])).toEqual([]);
	});

	it("runs only Biome for a staged JavaScript or Markdown file outside skills/agents", () => {
		expect(names(["scripts/dev/deps.mjs"])).toEqual(["biome"]);
		expect(names(["docs/follow-ups.md"])).toEqual(["biome"]);
	});

	it("adds tsc when a .ts, .mts or .cts file is staged", () => {
		for (const file of ["tests/now.test.ts", "src/a.mts", "src/a.cts"]) {
			expect(names([file])).toEqual(["biome", "tsc"]);
		}
	});

	it("adds validate-skills for staged skills/ or agents/ files", () => {
		expect(names(["skills/research/SKILL.md"])).toEqual([
			"biome",
			"validate-skills",
		]);
		expect(names(["agents/claim-verifier.md"])).toEqual([
			"biome",
			"validate-skills",
		]);
	});

	it("does not take a nested skills/ folder for the plugin's own", () => {
		expect(names(["tests/fixtures/skills/x.md"])).toEqual(["biome"]);
	});

	it("runs every check once for a mixed commit, Biome first", () => {
		expect(
			names(["skills/a/SKILL.md", "tests/b.test.ts", "agents/c.md"]),
		).toEqual(["biome", "tsc", "validate-skills"]);
	});
});

// A deletion or a move can leave a dangling agent reference or an import of a removed
// .ts module, so deleted paths count as staged too.
describe("stagedFiles", () => {
	const dirs = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});
	const repoWith = (files) => {
		const dir = initRepo(mkdtempSync(join(tmpdir(), "odin-precommit-")));
		dirs.push(dir);
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), text);
		}
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "files");
		return dir;
	};

	it("lists deleted files, so deleting an agent or a .ts module still runs their checks", () => {
		const dir = repoWith({ "agents/a.md": "a\n", "src/m.ts": "export {};\n" });
		git(dir, "rm", "-q", "agents/a.md", "src/m.ts");
		const staged = stagedFiles(dir).sort();
		expect(staged).toEqual(["agents/a.md", "src/m.ts"]);
		expect(checksFor(staged).map((c) => c.name)).toEqual([
			"biome",
			"tsc",
			"validate-skills",
		]);
	});

	it("lists a move as its old and new paths", () => {
		const dir = repoWith({ "agents/a.md": "a\n" });
		mkdirSync(join(dir, "docs"));
		git(dir, "mv", "agents/a.md", "docs/a.md");
		expect(stagedFiles(dir).sort()).toEqual(["agents/a.md", "docs/a.md"]);
	});

	it("lists added and modified files", () => {
		const dir = repoWith({ "x.mjs": "1\n" });
		writeFileSync(join(dir, "x.mjs"), "2\n");
		writeFileSync(join(dir, "y.mjs"), "3\n");
		git(dir, "add", "-A");
		expect(stagedFiles(dir).sort()).toEqual(["x.mjs", "y.mjs"]);
	});
});
