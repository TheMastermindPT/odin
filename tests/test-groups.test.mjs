// tests/test-groups.test.mjs: src/test-groups.ts, what `odin suite-proof` says of the groups
// of tests a project lists in `test_groups`: which still hold at a commit, which are owed,
// and which changed production files no group covers. In real repositories, with the run
// record written by hand; the last tests call the real `odin suite-proof`.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseOdinConfig } from "../skills/_shared/odin-config.mjs";
import { gitStateAt, suiteRunsFile } from "../skills/_shared/suite-runs.mjs";
import { groupLines } from "../src/test-groups.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { runOdin } from "./helpers/odin.ts";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});

const IMPORT = {
	name: "import in the browser",
	command: ["pnpm", "e2e:import"],
	paths: ["src/import/**", "e2e/import/**"],
};

/** A repository on a branch whose first commit holds the files the groups cover. */
const project = (test_groups = [IMPORT]) => {
	const root = mkdtempSync(join(tmpdir(), "odin test-groups-"));
	dirs.push(root);
	const dir = initRepo(join(root, "repo"));
	const put = (files) => {
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), text);
		}
	};
	const head = () => git(dir, "rev-parse", "HEAD");
	const commit = (files, ...options) => {
		put(files);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "work", ...options);
		return head();
	};
	const config = { version: 1, test_groups };
	git(dir, "switch", "-q", "-c", "feat");
	const first = commit({
		".odin/config.json": JSON.stringify(config),
		"src/import/read.ts": "export const read = 1;\n",
		"src/pay.ts": "export const pay = 1;\n",
	});
	const { worktree, commonDir } = gitStateAt(dir);
	/** A recorded run of the first group that passed on `at`, with `fields` over it. */
	const runOn = (at, fields = {}) => ({
		schema: 1,
		command: IMPORT.command,
		cwd: worktree,
		worktree,
		commit: at,
		commit_at_end: at,
		dirty: false,
		suite: false,
		started: "2026-12-22T10:00:00.000Z",
		ended: "2026-12-22T10:05:00.000Z",
		exit: 0,
		...fields,
	});
	const groups = parseOdinConfig(JSON.stringify(config)).test_groups;
	const lines = (runs, at = head()) =>
		groupLines(groups, runs, { root: dir, commit: at });
	const file = suiteRunsFile(commonDir);
	const record = (...texts) => {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, texts.map((text) => `${text}\n`).join(""));
	};
	return { dir, worktree, first, commit, runOn, lines, record };
};

const HOLDS = /^test group "import in the browser": holds: passed on /;
const OWED = /^test group "import in the browser": owed: /;
const CANNOT = /^test group "import in the browser": cannot tell: /;

describe("a group of tests", () => {
	it("holds while no file it names changed since its pass, and names that commit", () => {
		const p = project();
		p.commit({ "src/pay.ts": "export const pay = 2;\n" });
		const [line] = p.lines([p.runOn(p.first)]);
		expect(line).toMatch(HOLDS);
		expect(line).toContain(p.first);
		expect(line).not.toContain("to run it");
	});

	it("is owed when such a file changed: one is named, with the count and the command", () => {
		const p = project();
		p.commit({
			"src/import/read.ts": "export const read = 2;\n",
			"src/import/write.ts": "export const write = 1;\n",
		});
		expect(p.lines([p.runOn(p.first)])[0]).toBe(
			`test group "import in the browser": owed: src/import/read.ts changed since it passed on ${p.first} (2 such file(s)); to run it: odin queue -- pnpm e2e:import`,
		);
	});

	it("is owed when such a file was deleted, or moved out of its paths", () => {
		const gone = project();
		git(gone.dir, "rm", "-q", "src/import/read.ts");
		gone.commit({});
		expect(gone.lines([gone.runOn(gone.first)])[0]).toMatch(OWED);

		const moved = project();
		git(moved.dir, "mv", "src/import/read.ts", "src/read.ts");
		moved.commit({});
		const [line] = moved.lines([moved.runOn(moved.first)]);
		expect(line).toMatch(OWED);
		expect(line).toContain("src/import/read.ts changed");
	});

	it("is owed when its last run failed, also after an earlier pass", () => {
		const p = project();
		const later = p.commit({ "src/pay.ts": "export const pay = 2;\n" });
		const failed = p.runOn(later, { exit: 3 });
		const [line] = p.lines([p.runOn(p.first), failed]);
		expect(line).toMatch(OWED);
		expect(line).toContain(`failed with exit 3 on ${later}`);
		expect(p.lines([failed, p.runOn(later)])[0]).toMatch(HOLDS);
	});

	it("is owed when no run of exactly its command is on a clean tree", () => {
		const p = project();
		const [line] = p.lines([
			p.runOn(p.first, { dirty: true }),
			p.runOn(p.first, { commit_at_end: "b".repeat(40) }),
			p.runOn(p.first, { command: [...IMPORT.command, "--headed"] }),
			p.runOn(p.first, { cwd: `${p.worktree}/web` }),
		]);
		expect(line).toMatch(OWED);
		expect(line).toContain("no run of it from a clean work tree is recorded");
	});

	it("holds on a commit that was amended since, while its files are the same", () => {
		const p = project();
		const before = p.commit({ "src/pay.ts": "export const pay = 2;\n" });
		p.commit({ "src/pay.ts": "export const pay = 3;\n" }, "--amend");
		expect(p.lines([p.runOn(before)])[0]).toMatch(HOLDS);
	});

	it("is not judged by a run of other code, such as another branch that failed", () => {
		const p = project();
		git(p.dir, "switch", "-q", "-c", "other");
		const other = p.commit({ "src/import/read.ts": "broken\n" });
		git(p.dir, "switch", "-q", "feat");
		const runs = [p.runOn(p.first), p.runOn(other, { exit: 1 })];
		expect(p.lines(runs)[0]).toMatch(HOLDS);
	});

	it("cannot be told when git does not have the commit of its last run", () => {
		const p = project();
		const [line] = p.lines([p.runOn(p.first), p.runOn("c".repeat(40))]);
		expect(line).toMatch(CANNOT);
		expect(line).toContain("c".repeat(40));
		expect(line).toContain("odin queue -- pnpm e2e:import");
	});

	it.each([
		"pnpm-lock.yaml",
		"web/vite.config.ts",
		"tsconfig.base.json",
		"tests/helpers/server.ts",
	])("is owed after a change of %s, which may change any test", (path) => {
		const p = project();
		p.commit({ [path]: "changed\n" });
		const [line] = p.lines([p.runOn(p.first)]);
		expect(line).toMatch(OWED);
		expect(line).toContain(`${path} changed`);
	});

	it("is not owed after a change of test support that only another group names", () => {
		const pay = { name: "pay", command: ["pnpm", "e2e:pay"] };
		const p = project([IMPORT, { ...pay, paths: ["e2e/pay/**"] }]);
		p.commit({ "e2e/pay/cards.ts": "export const cards = [];\n" });
		const [first, second] = p.lines([
			p.runOn(p.first),
			p.runOn(p.first, { command: pay.command }),
		]);
		expect(first).toMatch(HOLDS);
		expect(second).toContain("owed: e2e/pay/cards.ts changed");
	});

	it("with a folder counts only the runs made there, and says how to run it", () => {
		const p = project([{ ...IMPORT, root: "web" }]);
		const inWeb = p.runOn(p.first, { cwd: `${p.worktree}/web` });
		expect(p.lines([inWeb])[0]).toMatch(HOLDS);
		const [line] = p.lines([p.runOn(p.first)]);
		expect(line).toMatch(OWED);
		expect(line).toContain("(cd web && odin queue -- pnpm e2e:import)");
	});
});

describe("the changed production files in no group", () => {
	it("are counted and named, tests and covered files left out", () => {
		const p = project();
		p.commit({
			"src/pay.test.ts": "test\n",
			"src/tax.ts": "export const tax = 1;\n",
		});
		expect(p.lines([])[1]).toBe(
			"test groups: changed production files of the branch in no group: 2, src/pay.ts, src/tax.ts",
		);
	});

	it("say why when the base of the branch cannot be told", () => {
		const p = project();
		git(p.dir, "switch", "-q", "-c", "third");
		git(p.dir, "branch", "-q", "-D", "main");
		expect(p.lines([])[1]).toMatch(/in no group: cannot tell: .*base/);
	});
});

describe("odin suite-proof with test groups", () => {
	it("adds the lines and changes neither the exit code nor the verdict", () => {
		const p = project();
		p.record(JSON.stringify(p.runOn(p.first, { exit: 1 })));
		const res = runOdin(["suite-proof"], p.dir);
		expect(res.status).toBe(0);
		const said = res.json();
		expect(said).toMatchObject({
			verdict: "uncertain",
			data: { state: "unconfigured" },
		});
		expect(said.diagnostics[0]).toMatch(OWED);
		expect(said.diagnostics[2]).toContain("information only");
	});

	it("says nothing of groups when none is listed", () => {
		const p = project([]);
		const said = runOdin(["suite-proof"], p.dir).json();
		expect(said.diagnostics.join("\n")).not.toContain("test group");
	});

	it("calls no group holding when the record is broken", () => {
		const p = project();
		p.record(JSON.stringify(p.runOn(p.first)), '{"schema":1,"com');
		const res = runOdin(["suite-proof"], p.dir);
		expect(res.status).toBe(2);
		expect(res.json().summary).toContain("cannot be read");
		expect(res.stdout).not.toContain("holds");
	});
});
