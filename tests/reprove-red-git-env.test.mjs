// tests/reprove-red-git-env.test.mjs — the runner never gets a variable that points git
// at a repository (W3a S3-3, coverage): all eight GIT_LOCATION names are scrubbed, in
// any case (Windows reads `git_dir` as GIT_DIR), so a test that runs git in the scratch
// copy finds the scratch repository, never the caller's.

import { afterEach, describe, expect, it } from "vitest";
import { GIT_LOCATION } from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	commitAll,
	git,
	NODE,
	newRepo,
	put,
	runHelper,
	TEST_TIMEOUT,
} from "./fixtures/reprove-red-harness.mjs";

afterEach(cleanup);

const NAMES = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_PREFIX",
	"GIT_NAMESPACE",
];

// The runner stand-in: its failure message names each GIT_LOCATION variable it was
// given (any case) and the repository git finds from its folder.
const RUNNER = `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const names = new Set(${JSON.stringify(NAMES)});
const keys = Object.keys(process.env).filter((k) => names.has(k.toUpperCase()));
const gitdir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
writeFileSync(process.argv[2], '<?xml version="1.0"?><testsuites><testsuite name="x"><testcase classname="t/a.test.ts" name="n"><failure message="' + esc("keys=" + keys.join(",") + " gitdir=" + gitdir) + '"/></testcase></testsuite></testsuites>\\n');
process.exit(1);
`;

describe("reprove-red's runner environment (S3-3)", () => {
	it("GIT_LOCATION is exactly the eight names", () => {
		expect([...GIT_LOCATION].sort()).toEqual([...NAMES].sort());
	});

	it(
		"scrubs lowercase, mixed-case and every one of the eight names",
		() => {
			const repo = newRepo();
			put(repo, "runner.mjs", RUNNER);
			put(repo, "t/a.test.ts", "x\n");
			commitAll(repo, "base");
			put(repo, "t/a.test.ts", "x\ny\n");
			const commit = commitAll(repo, "slice");
			// As a git hook in the developer's repository sets them: pointing at it.
			const ownGit = git(repo, "rev-parse", "--absolute-git-dir");
			const env = {
				git_dir: ownGit,
				Git_Work_Tree: repo,
				GIT_INDEX_FILE: `${ownGit}/index`,
				gIT_cOMMON_dIR: ownGit,
				GIT_OBJECT_DIRECTORY: `${ownGit}/objects`,
				GIT_ALTERNATE_OBJECT_DIRECTORIES: `${ownGit}/objects`,
				git_prefix: "",
				GIT_NAMESPACE: "elsewhere",
			};
			const run = runHelper(
				[
					"--commit",
					commit,
					"--test",
					"t/a.test.ts::n",
					"--",
					NODE,
					"runner.mjs",
					"{report}",
				],
				repo,
				env,
			);
			expect(run.stderr).toBe("");
			const reason = run.lines.find((l) => l.startsWith("reason: "));
			expect(reason).toMatch(/^reason: t\/a\.test\.ts::n: keys= gitdir=/);
			const gitdir = reason?.split(" gitdir=")[1] ?? "";
			expect(gitdir).not.toBe("");
			expect(gitdir.replace(/\\/g, "/")).not.toBe(ownGit.replace(/\\/g, "/"));
		},
		TEST_TIMEOUT,
	);
});
