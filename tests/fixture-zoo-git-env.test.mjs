// tests/fixture-zoo-git-env.test.mjs — fixture zoo: git variables inherited from a parent.
// A git hook, an editor or a worktree script often runs odin with GIT_DIR,
// GIT_WORK_TREE and GIT_INDEX_FILE already set, pointing at the developer's repository.
// Passed on, they make every git call in the scratch copy act on that repository: a test
// that commits in its own folder would commit into the real one. Run the way the
// developer runs it (`odin preflight`, then `odin reprove-red` with its re-proof line)
// with the three set, the real repository's HEAD, refs, index, status and config must
// stay exactly as they were, while the slice's test (which commits in its folder) still
// re-proves red. Vitest is the real one, linked in.

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GIT_LOCATION } from "../skills/_shared/reprove-red.mjs";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	cleanupZoo,
	preflightThenReprove,
	SLICE_FILE,
	sliceContract,
	ZOO_TIMEOUT,
	zooGitEnv,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TEST = "tests/tag.test.mjs";
const TITLE = "B1: tag names the release";

// The slice's test: like many tooling tests it stages and commits in its own folder,
// then checks the code under test (a stub at the base, so it is red there).
const COMMITTING_TEST = `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { tag } from "../src/tag.mjs";
it(${JSON.stringify(TITLE)}, () => {
	const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], { stdio: "ignore" });
	writeFileSync("written-by-the-test.txt", "x\\n");
	git("add", "-A");
	git("commit", "-q", "--allow-empty", "-m", "committed by the test");
	expect(tag()).toBe("v1");
});
`;

describe("fixture zoo: GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE inherited from a parent", () => {
	it(
		"odin preflight and odin reprove-red leave the real repository untouched, and the slice still re-proves red",
		() => {
			const repo = zooRepo();
			linkVitest(repo);
			repo.put("package.json", '{ "name": "tool", "type": "module" }\n');
			repo.put("src/tag.mjs", 'export const tag = () => "";\n');
			const base = repo.commit("base");
			repo.put("src/tag.mjs", 'export const tag = () => "v1";\n');
			repo.put(TEST, COMMITTING_TEST);
			const candidate = repo.commit("slice");
			const gitDir = repo.git("rev-parse", "--absolute-git-dir");
			const env = {
				GIT_DIR: gitDir,
				GIT_WORK_TREE: repo.dir,
				GIT_INDEX_FILE: join(gitDir, "index"),
			};
			const behaviors = [{ id: "B1", does: "tags", test: TITLE, file: TEST }];
			// The slice file is written before the snapshot, so it is part of "as it was".
			repo.put(SLICE_FILE, sliceContract(behaviors));
			const before = repo.snapshot();

			const { status, preflight, runs } = preflightThenReprove(repo, {
				base,
				candidate,
				behaviors,
				env,
			});

			expect.soft(repo.snapshot()).toEqual(before);
			expect.soft(status, JSON.stringify(preflight)).toBe(0);
			expect.soft(preflight.verdict).toBe("acceptable");
			expect(runs).toHaveLength(1);
			const [run] = runs;
			expect
				.soft(run?.envelope.verdict, JSON.stringify(run?.envelope))
				.toBe("acceptable");
			expect.soft(run?.envelope.data?.tests).toEqual([
				expect.objectContaining({
					id: `${TEST}::${TITLE}`,
					bucket: "failed",
				}),
			]);
		},
		ZOO_TIMEOUT,
	);
});

// S3-3: the zoo's own git scrubs the same eight names reprove-red.mjs's runner never
// gets (its GIT_LOCATION), in any case, so a zoo built under a git hook acts on itself.
describe("fixture zoo: gitIn scrubs every variable that points git at a repository", () => {
	const NAMES = [
		"git_dir",
		"Git_Work_Tree",
		"GIT_INDEX_FILE",
		"gIT_cOMMON_dIR",
		"GIT_OBJECT_DIRECTORY",
		"GIT_ALTERNATE_OBJECT_DIRECTORIES",
		"git_prefix",
		"GIT_NAMESPACE",
	];

	/** Runs `fn` with `vars` set in this process's environment, then restores it. */
	const withProcessEnv = (vars, fn) => {
		const saved = { ...process.env };
		Object.assign(process.env, vars);
		try {
			return fn();
		} finally {
			for (const key of Object.keys(process.env))
				if (!(key in saved)) delete process.env[key];
			Object.assign(process.env, saved);
		}
	};

	it("leaves none of the eight names, in any case, and keeps what the call sets", () => {
		const vars = Object.fromEntries(NAMES.map((name) => [name, "x"]));
		const env = withProcessEnv(vars, () =>
			zooGitEnv({ GIT_AUTHOR_NAME: "zoo" }),
		);
		const left = Object.keys(env).filter((key) =>
			GIT_LOCATION.has(key.toUpperCase()),
		);
		expect(left).toEqual([]);
		expect(env.GIT_AUTHOR_NAME).toBe("zoo");
		expect(zooGitEnv({ git_dir: "y" }).git_dir).toBe("y");
	});

	it(
		"an inherited GIT_COMMON_DIR never redirects the zoo's git",
		() => {
			const repo = zooRepo();
			const other = zooRepo();
			const otherGit = other.git("rev-parse", "--absolute-git-dir");
			const common = withProcessEnv({ GIT_COMMON_DIR: otherGit }, () =>
				repo.git("rev-parse", "--path-format=absolute", "--git-common-dir"),
			);
			expect(common.replace(/\\/g, "/")).toBe(
				repo.git("rev-parse", "--absolute-git-dir").replace(/\\/g, "/"),
			);
		},
		ZOO_TIMEOUT,
	);
});
