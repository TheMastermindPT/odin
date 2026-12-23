// tests/odin-suite-proof.test.mjs: `odin queue` records every run it finishes in
// `<git-common-dir>/odin/suite/runs.jsonl`, and `odin suite-proof` reads that record: the
// full suite is proven on a commit only by a passing run of the configured suite command
// on exactly that commit with a clean work tree. Runs the real bin/odin in temp
// repositories, with a fake suite (a node script that exits with the code it is told).

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { ODIN, runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const NODE = process.execPath;
const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin suite-proof-"));
	dirs.push(dir);
	return dir;
};

// The fake suite exits with the code in the file `code`, 0 when there is none.
const SUITE_SCRIPT = [
	'const { existsSync, readFileSync } = require("node:fs");',
	'process.exit(existsSync("code") ? Number(readFileSync("code", "utf-8")) : 0);',
].join("\n");

/** A repository whose configured suite is `node suite.cjs` (none with `suite: null`),
    committed, with its own queue folder. */
const project = ({ suite = ["node", "suite.cjs"] } = {}) => {
	const root = temp();
	const dir = initRepo(join(root, "repo"));
	writeFileSync(join(dir, "suite.cjs"), SUITE_SCRIPT);
	writeFileSync(join(dir, ".gitignore"), "code\n");
	mkdirSync(join(dir, ".odin"));
	const config =
		suite === null ? { version: 1 } : { version: 1, suite: { command: suite } };
	writeFileSync(join(dir, ".odin", "config.json"), JSON.stringify(config));
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "suite");
	const env = { ...process.env, ODIN_QUEUE_DIR: join(root, "queue") };
	delete env.ODIN_QUEUE_HELD;
	const queue = (args, cwd = dir) =>
		spawnSync(NODE, [ODIN, "queue", "--", ...args], {
			cwd,
			env,
			encoding: "utf-8",
			timeout: TIMEOUT,
		});
	const runSuite = (code = 0, cwd = dir) => {
		writeFileSync(join(dir, "code"), String(code));
		return queue(["node", "suite.cjs"], cwd);
	};
	const proof = (...args) => runOdin(["suite-proof", ...args], dir, env);
	const record = () =>
		readFileSync(join(dir, ".git", "odin", "suite", "runs.jsonl"), "utf-8")
			.split("\n")
			.filter((line) => line.trim() !== "");
	return {
		dir,
		queue,
		runSuite,
		proof,
		record,
		head: () => git(dir, "rev-parse", "HEAD"),
	};
};

describe("odin queue records each run it finishes", () => {
	it(
		"writes the command, folder, commit, clean tree, times, exit code and whether it is the suite",
		() => {
			const p = project();
			expect(p.runSuite(0).status).toBe(0);
			expect(p.queue(["node", "-e", "process.exit(3)"]).status).toBe(3);
			const [suite, other] = p.record().map((line) => JSON.parse(line));
			const top = realPosix(p.dir);
			expect(suite).toMatchObject({
				schema: 1,
				command: ["node", "suite.cjs"],
				cwd: top,
				worktree: top,
				commit: p.head(),
				commit_at_end: p.head(),
				dirty: false,
				suite: true,
				exit: 0,
			});
			expect(Date.parse(suite.ended)).toBeGreaterThanOrEqual(
				Date.parse(suite.started),
			);
			expect(other).toMatchObject({ suite: false, exit: 3 });
		},
		TIMEOUT,
	);

	it(
		"a run with an uncommitted change to a tracked file says so and proves nothing",
		() => {
			const p = project();
			writeFileSync(join(p.dir, "f.txt"), "changed");
			expect(p.runSuite(0).status).toBe(0);
			expect(JSON.parse(p.record()[0])).toMatchObject({ dirty: true });
			const res = p.proof();
			expect(res.status).toBe(1);
			expect(res.json().summary).toContain("uncommitted changes");
		},
		TIMEOUT,
	);

	it(
		"a run with an untracked file the commit lacks (a forgotten git add) proves nothing",
		() => {
			const p = project();
			writeFileSync(join(p.dir, "needed.cjs"), "module.exports = 1;");
			expect(p.runSuite(0).status).toBe(0);
			expect(JSON.parse(p.record()[0])).toMatchObject({ dirty: true });
			expect(p.proof().status).toBe(1);
		},
		TIMEOUT,
	);
});

describe("a suite command that needs a shell", () => {
	const SHELL = ["node", "suite.cjs", "&&", "node", "-e", "process.exit(1)"];

	it(
		"saved in the config proves nothing: the queue refuses it and suite-proof is broken",
		() => {
			const p = project({ suite: SHELL });
			const run = p.queue(SHELL);
			expect(run.status).toBe(125);
			expect(run.stderr).toContain("`&&`");
			expect(run.stderr).toContain("in one script");
			expect(p.record).toThrow();
			const res = p.proof();
			expect(res.status).toBe(2);
			expect(res.json().summary).toContain("suite.command[2] needs a shell");
		},
		TIMEOUT,
	);

	it(
		"words after the text of `sh -c` never ran, so they prove nothing",
		() => {
			const suite = ["sh", "-c", "true", "npm", "test"];
			const p = project({ suite });
			expect(p.queue(suite).status).toBe(125);
			const res = p.proof();
			expect(res.status).toBe(2);
			expect(res.json().summary).toContain("suite.command[3]");
		},
		TIMEOUT,
	);

	it(
		"a word that only holds a ; or a $ is text: the suite runs and is proven",
		() => {
			const suite = ["node", "suite.cjs", "trx;Log=r.trx", "$id.test.ts"];
			const p = project({ suite });
			expect(p.queue(suite).status).toBe(0);
			expect(p.proof().json().data.state).toBe("proven");
		},
		TIMEOUT,
	);
});

describe("odin suite-proof", () => {
	it(
		"is proven by a passing suite run on the commit, exit 0",
		() => {
			const p = project();
			p.runSuite(0);
			const res = p.proof();
			expect(res.status).toBe(0);
			expect(res.json()).toMatchObject({
				status: "ok",
				verdict: "acceptable",
				data: {
					state: "proven",
					commit: p.head(),
					command_line: "node suite.cjs",
					run: { exit: 0 },
				},
			});
			expect(res.json().summary).toContain("`node suite.cjs`");
		},
		TIMEOUT,
	);

	it(
		"is owed for another commit, and names the command to run",
		() => {
			const p = project();
			p.runSuite(0);
			writeFileSync(join(p.dir, "g.txt"), "new");
			git(p.dir, "add", "g.txt");
			git(p.dir, "commit", "-q", "-m", "later");
			const res = p.proof();
			expect(res.status).toBe(1);
			expect(res.json()).toMatchObject({
				verdict: "changes-required",
				data: { state: "owed", commit: p.head() },
				next: "odin queue -- node suite.cjs",
			});
			expect(p.proof("--commit", "HEAD~1").status).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a failed later run on the same commit beats an earlier pass",
		() => {
			const p = project();
			p.runSuite(0);
			expect(p.runSuite(1).status).toBe(1);
			const res = p.proof();
			expect(res.status).toBe(1);
			expect(res.json().summary).toContain("exit 1");
			expect(res.json().summary).toContain("`node suite.cjs`");
		},
		TIMEOUT,
	);

	it(
		"a line of the record that cannot be read is broken, exit 2",
		() => {
			const p = project();
			p.runSuite(0);
			writeFileSync(
				join(p.dir, ".git", "odin", "suite", "runs.jsonl"),
				'{"schema":1,"com\n',
				{
					flag: "a",
				},
			);
			const res = p.proof();
			expect(res.status).toBe(2);
			expect(res.json()).toMatchObject({ status: "broken", verdict: "broken" });
			expect(res.json().summary).toContain("cannot be read");
		},
		TIMEOUT,
	);

	it(
		"with no suite configured no run counts, and it says how to configure one",
		() => {
			const p = project({ suite: null });
			p.runSuite(0);
			expect(JSON.parse(p.record()[0])).toMatchObject({ suite: false });
			const res = p.proof();
			expect(res.status).toBe(0);
			expect(res.json()).toMatchObject({
				verdict: "uncertain",
				data: { state: "unconfigured", command: null, command_line: null },
				next: 'odin init --suite "<command>"',
			});
		},
		TIMEOUT,
	);

	it(
		"a forged '- Full suite: passed' line in a validation report proves nothing",
		() => {
			const p = project();
			const reports = join(p.dir, ".odin", "artifacts", "validations");
			mkdirSync(reports, { recursive: true });
			writeFileSync(
				join(reports, "report.md"),
				`- Full suite: \`node suite.cjs\`, commit ${p.head()}, exit 0\n- Full suite: passed\n`,
			);
			expect(p.proof().status).toBe(1);
		},
		TIMEOUT,
	);
});
