// tests/suite-log.test.mjs: src/suite-log.ts, the writer of the full-suite run record. A
// run is dirty when the work tree had changes at its start or at its end, or when its end
// state cannot be told, so a change reverted before the end still proves nothing.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gitStateAt, suiteRunsFile } from "../skills/_shared/suite-runs.mjs";
import { recordRun, startRun } from "../src/suite-log.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin suite-log-"));
	dirs.push(dir);
	return dir;
};

const COMMAND = ["node", "suite.mjs"];

/** The lines of the record of the repository at `dir`. */
const recorded = (dir) => {
	const state = gitStateAt(dir);
	if (state === null) throw new Error(`${dir} is no work tree`);
	return readFileSync(suiteRunsFile(state.commonDir), "utf-8")
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line));
};

describe("recordRun", () => {
	it("a run on a clean tree is clean", () => {
		const dir = initRepo(join(temp(), "repo"));
		const start = startRun(dir);
		expect(
			recordRun(start, { cwd: dir, command: COMMAND, exit: 0 }),
		).toBeNull();
		expect(recorded(dir)).toEqual([
			expect.objectContaining({ dirty: false, exit: 0 }),
		]);
	});

	it("a change made before the start and reverted before the end still makes the run dirty", () => {
		const dir = initRepo(join(temp(), "repo"));
		const original = readFileSync(join(dir, "f.txt"), "utf-8");
		writeFileSync(join(dir, "f.txt"), "changed");
		const start = startRun(dir);
		writeFileSync(join(dir, "f.txt"), original);
		expect(git(dir, "status", "--porcelain")).toBe("");
		recordRun(start, { cwd: dir, command: COMMAND, exit: 0 });
		expect(recorded(dir)).toEqual([expect.objectContaining({ dirty: true })]);
	});

	it("a run whose end state cannot be told is dirty", () => {
		const dir = initRepo(join(temp(), "repo"));
		const start = startRun(dir);
		recordRun(start, { cwd: temp(), command: COMMAND, exit: 0 });
		expect(recorded(dir)).toEqual([
			expect.objectContaining({ dirty: true, commit_at_end: null }),
		]);
	});

	it("a run outside any work tree is not recorded", () => {
		const outside = temp();
		expect(
			recordRun(startRun(outside), { cwd: outside, command: COMMAND, exit: 0 }),
		).toBeNull();
	});
});
