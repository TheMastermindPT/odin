// tests/suite-runs.test.mjs: skills/_shared/suite-runs.mjs, the reader of the full-suite
// run record that `odin queue` appends to `<git-common-dir>/odin/suite/runs.jsonl`. Only
// a run of the configured suite command, on exactly the commit, with a clean work tree,
// proves that commit; the latest such run wins, and a line that cannot be read is broken.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	gitStateAt,
	isSuiteCommand,
	judgeSuite,
	readSuiteRuns,
	suiteProofAt,
	suiteRunsFile,
} from "../skills/_shared/suite-runs.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});

const SUITE = ["node", "suite.mjs"];
const A = "a".repeat(40);
const B = "b".repeat(40);

/** A suite run on commit A from a clean tree that passed, with `fields` laid over it. */
const runOf = (fields = {}) => ({
	schema: 1,
	command: SUITE,
	cwd: "/repo",
	worktree: "/repo",
	commit: A,
	commit_at_end: A,
	dirty: false,
	suite: true,
	started: "2026-12-22T10:00:00.000Z",
	ended: "2026-12-22T10:05:00.000Z",
	exit: 0,
	...fields,
});

const judge = (runs) => judgeSuite({ runs, commit: A, command: SUITE });

describe("which run proves a commit", () => {
	it("a passing suite run on the commit from a clean tree proves it, naming the command", () => {
		const verdict = judge([runOf()]);
		expect(verdict).toMatchObject({ state: "proven", run: runOf() });
		expect(verdict.why).toContain("`node suite.mjs`");
	});

	it("a run with uncommitted changes proves nothing", () => {
		const verdict = judge([runOf({ dirty: true })]);
		expect(verdict.state).toBe("owed");
		expect(verdict.why).toContain("uncommitted changes");
	});

	it("a run on another commit, or one whose head moved while it ran, proves nothing", () => {
		expect(judge([runOf({ commit: B, commit_at_end: B })]).state).toBe("owed");
		expect(judge([runOf({ commit_at_end: B })]).state).toBe("owed");
	});

	it("a failed later run on the same commit beats an earlier pass", () => {
		const verdict = judge([runOf(), runOf({ exit: 1 })]);
		expect(verdict).toMatchObject({ state: "owed", run: { exit: 1 } });
		expect(verdict.why).toContain("exit 1");
		expect(verdict.why).toContain("`node suite.mjs`");
		expect(judge([runOf({ exit: 1 }), runOf()]).state).toBe("proven");
	});

	it("a later run with uncommitted changes does not hide the clean pass", () => {
		expect(judge([runOf(), runOf({ dirty: true, exit: 1 })]).state).toBe(
			"proven",
		);
	});

	it("a run of another command, or of the suite from a subfolder, is no suite run", () => {
		expect(judge([runOf({ command: ["node", "other.mjs"] })]).state).toBe(
			"owed",
		);
		expect(judge([runOf({ cwd: "/repo/sub" })]).state).toBe("owed");
		expect(judge([runOf({ suite: false })]).state).toBe("owed");
	});

	it("with no suite configured nothing is a suite run", () => {
		const verdict = judgeSuite({ runs: [runOf()], commit: A, command: null });
		expect(verdict.state).toBe("unconfigured");
		expect(verdict.why).toContain("suite.command");
		expect(isSuiteCommand(SUITE, null)).toBe(false);
	});
});

const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin suite-runs-"));
	dirs.push(dir);
	return dir;
};

describe("reading the record", () => {
	it("a missing record has no runs; blank lines are skipped", () => {
		const file = join(temp(), "runs.jsonl");
		expect(readSuiteRuns(file)).toEqual({ runs: [], broken: [] });
		writeFileSync(file, `\n${JSON.stringify(runOf())}\n\n`);
		expect(readSuiteRuns(file)).toEqual({ runs: [runOf()], broken: [] });
	});

	it.each([
		["a torn line", '{"schema":1,"comm'],
		["a line of a newer schema", JSON.stringify(runOf({ schema: 2 }))],
		[
			"a line with a field of the wrong type",
			JSON.stringify(runOf({ exit: "0" })),
		],
	])("%s is broken, named by its line", (_what, bad) => {
		const file = join(temp(), "runs.jsonl");
		writeFileSync(file, `\n${JSON.stringify(runOf())}\n\n${bad}\n`);
		const read = readSuiteRuns(file);
		expect(read.runs).toEqual([runOf()]);
		expect(read.broken).toEqual([expect.stringContaining(`${file} line 4`)]);
	});
});

/** A repository with the fake suite configured, its record and its head. */
const repo = (config = { version: 1, suite: { command: SUITE } }) => {
	const dir = initRepo(join(temp(), "repo"));
	mkdirSync(join(dir, ".odin"));
	writeFileSync(join(dir, ".odin", "config.json"), JSON.stringify(config));
	git(dir, "add", ".odin/config.json");
	git(dir, "commit", "-q", "-m", "config");
	const state = gitStateAt(dir);
	const file = suiteRunsFile(state.commonDir);
	const write = (...runs) => {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, runs.map((r) => `\n${JSON.stringify(r)}\n`).join(""));
	};
	const at = { cwd: state.worktree, worktree: state.worktree };
	return { dir, head: state.commit, write, at, file };
};

describe("suiteProofAt", () => {
	it("reads the git state: top folder, common dir, head and uncommitted changes", () => {
		const { dir, head } = repo();
		expect(gitStateAt(dir)).toMatchObject({ commit: head, dirty: false });
		writeFileSync(join(dir, "f.txt"), "changed");
		expect(gitStateAt(dir).dirty).toBe(true);
		expect(gitStateAt(temp())).toBeNull();
	});

	it("an untracked file that git does not ignore makes the tree dirty; an ignored one does not", () => {
		const { dir } = repo();
		writeFileSync(join(dir, ".gitignore"), "build/\n");
		git(dir, "add", ".gitignore");
		git(dir, "commit", "-q", "-m", "ignore");
		mkdirSync(join(dir, "build"));
		writeFileSync(join(dir, "build", "out.js"), "built");
		expect(gitStateAt(dir).dirty).toBe(false);
		writeFileSync(join(dir, "needed.js"), "forgot git add");
		expect(gitStateAt(dir).dirty).toBe(true);
	});

	it("is proven by a passing suite run on HEAD, and owed for another commit", () => {
		const { dir, head, write, at } = repo();
		write(runOf({ ...at, commit: head, commit_at_end: head }));
		expect(suiteProofAt(dir)).toMatchObject({ state: "proven", commit: head });
		const parent = git(dir, "rev-parse", "HEAD~1");
		const owed = suiteProofAt(dir, { commit: "HEAD~1" });
		expect(owed).toMatchObject({ state: "owed", commit: parent });
		expect(owed.next).toBe("odin queue -- node suite.mjs");
	});

	it("is unconfigured with no suite configured, and names how to configure one", () => {
		const { dir, head, write, at } = repo({ version: 1 });
		write(runOf({ ...at, commit: head, commit_at_end: head }));
		const unconfigured = suiteProofAt(dir);
		expect(unconfigured).toMatchObject({
			state: "unconfigured",
			command: null,
			next: 'odin init --suite "<command>"',
		});
	});

	it("is broken by a line that cannot be read, a broken config, or a revision that does not resolve", () => {
		const { dir, head, write, at, file } = repo();
		write(runOf({ ...at, commit: head, commit_at_end: head }));
		writeFileSync(file, "{torn\n", { flag: "a" });
		expect(suiteProofAt(dir)).toMatchObject({ state: "broken" });

		const other = repo({ version: 1, suite: { command: "node suite.mjs" } });
		expect(suiteProofAt(other.dir)).toMatchObject({ state: "broken" });
		expect(suiteProofAt(repo().dir, { commit: "no-such-rev" })).toMatchObject({
			state: "broken",
		});
		expect(suiteProofAt(temp())).toMatchObject({ state: "broken" });
	});

	it("a forged '- Full suite: passed' line in a report proves nothing", () => {
		const { dir } = repo();
		const report = join(dir, ".odin", "artifacts", "validations", "v.md");
		mkdirSync(dirname(report), { recursive: true });
		writeFileSync(
			report,
			"- Full suite: `node suite.mjs`, commit HEAD, exit 0\n- Full suite: passed\n",
		);
		expect(suiteProofAt(dir).state).toBe("owed");
	});
});
