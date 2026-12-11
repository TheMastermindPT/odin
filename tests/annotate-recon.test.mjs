// tests/annotate-recon.test.mjs: annotate's deterministic recon helper. It counts the
// files git sees under a target folder (exact, .gitignore-aware), so the skill never
// asks an agent to estimate counts. Every case it cannot count (no repository, git
// failing) is a distinct diagnostic and a non-zero exit, never an empty answer.

import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initRepo } from "./helpers/git-fixtures.mjs";
import {
	block,
	cleanRecon,
	git,
	header,
	headers,
	many,
	put,
	recon,
	reconWith,
	repoWith,
	TIMEOUT,
	tempDir,
} from "./helpers/recon-fixtures.mjs";

afterEach(cleanRecon);

describe("recon: folder counts", () => {
	it(
		"counts a folder with 150+ tracked files exactly, with recursive totals",
		() => {
			const dir = repoWith({ ...many("src/big", 163), "src/top.ts": "x\n" });
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "status")).toBe("ok");
			expect(header(res.stdout, "files")).toBe("165");
			const folders = block(res.stdout, "folders");
			expect(folders).toContain("./\ttotal=165\tdirect=1");
			expect(folders).toContain("src/\ttotal=164\tdirect=1");
			expect(folders).toContain("src/big/\ttotal=163\tdirect=163");
		},
		TIMEOUT,
	);

	it(
		"lists each folder right before its subfolders",
		() => {
			const dir = repoWith({ "a-b/x.ts": "x\n", "a/c/z.ts": "x\n" });
			const res = recon(dir, ".");
			expect(block(res.stdout, "folders").map((r) => r.split("\t")[0])).toEqual(
				["./", "a-b/", "a/", "a/c/"],
			);
		},
		TIMEOUT,
	);

	it(
		"leaves an ignored folder out, even when it holds files",
		() => {
			const dir = repoWith({
				".gitignore": "dist/\n",
				"src/a.ts": "x\n",
			});
			put(dir, "dist/bundle.js");
			put(dir, "dist/deep/chunk.js");
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			const folders = block(res.stdout, "folders");
			expect(folders.filter((row) => row.startsWith("dist/"))).toEqual([]);
			expect(folders).toContain("src/\ttotal=1\tdirect=1");
		},
		TIMEOUT,
	);

	it(
		"counts a new file git does not ignore and drops a tracked file deleted from disk",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n", "src/gone.ts": "x\n" });
			put(dir, "src/new.ts");
			rmSync(join(dir, "src", "gone.ts"));
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "untracked")).toBe("1");
			expect(block(res.stdout, "folders")).toContain("src/\ttotal=2\tdirect=2");
		},
		TIMEOUT,
	);

	it(
		"scopes the rows to a subfolder target, named from the repository root",
		() => {
			const dir = repoWith({ ...many("pkg/app/src", 12), "other/b.ts": "x\n" });
			const res = recon(dir, "pkg/app");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "target")).toBe("pkg/app");
			const folders = block(res.stdout, "folders");
			expect(folders).toEqual([
				"pkg/app/\ttotal=12\tdirect=0",
				"pkg/app/src/\ttotal=12\tdirect=12",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: a target it cannot count is broken, never estimated", () => {
	it(
		"outside a git repository: a distinct diagnostic, exit 1, no folder rows",
		() => {
			const dir = tempDir();
			put(dir, "src/a.ts");
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: not a git repository: .\n");
			expect(header(res.stdout, "status")).toBe("broken");
			expect(header(res.stdout, "files")).toBeUndefined();
			expect(block(res.stdout, "folders")).toEqual([]);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\ttarget\tnot a git repository: .",
			]);
		},
		TIMEOUT,
	);

	it(
		"git that cannot run is its own diagnostic, not an empty repository",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = reconWith({ PATH: "", Path: "" }, dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: git is not installed or not on PATH\n",
			);
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a missing target is its own diagnostic, not an empty count",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = recon(dir, "nope");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: target not found: nope\n");
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"more than one target, or a flag, is a usage error (exit 2)",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			for (const args of [["src", "other"], ["--json"]]) {
				const res = recon(dir, ...args);
				expect(res.status).toBe(2);
				expect(res.stderr).toMatch(/^recon: usage: /);
				expect(res.stdout).toBe("");
			}
		},
		TIMEOUT,
	);
});

describe("recon: files git lists but the working tree does not hold", () => {
	it(
		"leaves files outside a sparse checkout out of the counts and the manifests, with a note",
		() => {
			const dir = repoWith({
				"a/package.json": '{ "name": "a" }\n',
				"b/package.json": '{ "name": "b" }\n',
				"b/x.ts": "x\n",
			});
			git(dir, "sparse-checkout", "set", "a");
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(headers(res.stdout, "note")).toEqual([
				"sparse checkout: 2 files outside the checkout are not counted",
			]);
			const folders = block(res.stdout, "folders");
			expect(folders.filter((row) => row.startsWith("b/"))).toEqual([]);
			expect(block(res.stdout, "manifests")).toEqual([
				"a/package.json\tkind=npm\tname=a",
			]);
		},
		TIMEOUT,
	);

	it(
		"counts neither a submodule nor a nested repository as a file, and names both",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const head = git(dir, "rev-parse", "HEAD");
			mkdirSync(join(dir, "libs", "sub"), { recursive: true });
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`160000,${head},libs/sub`,
			);
			git(dir, "commit", "-q", "-m", "gitlink");
			initRepo(join(dir, "tools", "nested"));
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "files")).toBe("2");
			expect(headers(res.stdout, "note")).toEqual([
				"submodules not counted: libs/sub",
				"nested repositories not counted: tools/nested",
			]);
			expect(block(res.stdout, "folders")).toEqual([
				"./\ttotal=2\tdirect=1",
				"src/\ttotal=1\tdirect=1",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: a target with no files says why", () => {
	it(
		"an ignored target is broken, never an empty count",
		() => {
			const dir = repoWith({ ".gitignore": "dist/\n" });
			put(dir, "dist/a.js");
			const res = recon(dir, "dist");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: target is ignored by git: dist\n",
			);
		},
		TIMEOUT,
	);

	it(
		"a symlinked target is broken, because git does not follow links",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			symlinkSync(
				join(dir, "src"),
				join(dir, "link"),
				process.platform === "win32" ? "junction" : "dir",
			);
			const res = recon(dir, "link");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: target is a symlink: link; run recon on the folder it points to\n",
			);
		},
		TIMEOUT,
	);

	it.skipIf(process.platform === "linux")(
		"a target whose case differs from what git tracks is broken and names git's spelling",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			renameSync(join(dir, "src"), join(dir, "tmp"));
			renameSync(join(dir, "tmp"), join(dir, "SRC"));
			const res = recon(dir, "SRC");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: target case does not match git: SRC, git tracks src\n",
			);
		},
		TIMEOUT,
	);

	it(
		"an empty folder is an exact 0 with a note, not broken",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			mkdirSync(join(dir, "empty"));
			const res = recon(dir, "empty");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "files")).toBe("0");
			expect(headers(res.stdout, "note")).toEqual([
				"no files git sees under the target",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: names git prints", () => {
	it.skipIf(process.platform === "win32")(
		"a backslash in a file name stays part of the name, never a folder separator",
		() => {
			const dir = repoWith({ "src/a\\b.ts": "x\n" });
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "folders")).toEqual([
				"./\ttotal=2\tdirect=1",
				"src/\ttotal=1\tdirect=1",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: more shapes of a repository", () => {
	it(
		"counts a skip-worktree file that is on disk",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			git(dir, "update-index", "--skip-worktree", "src/a.ts");
			const res = recon(dir, "src");
			expect(header(res.stdout, "files")).toBe("1");
			expect(headers(res.stdout, "note")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"reads a name with spaces and non-ASCII letters exactly, with core.quotePath on",
		() => {
			const dir = repoWith({ "src/my dir/ä ñ.ts": "x\n" });
			git(dir, "config", "core.quotePath", "true");
			const res = recon(dir, "src");
			expect(res.status).toBe(0);
			expect(block(res.stdout, "folders")).toEqual([
				"src/\ttotal=1\tdirect=0",
				"src/my dir/\ttotal=1\tdirect=1",
			]);
		},
		TIMEOUT,
	);

	it(
		"keeps the 500 largest of 502 folders and says so in a note",
		() => {
			const files = {};
			for (let i = 0; i < 501; i += 1)
				files[`d${String(i).padStart(3, "0")}/a.ts`] = "x\n";
			const dir = repoWith(files);
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(headers(res.stdout, "note")).toEqual([
				"folders: showing the 500 largest of 502; run recon on a subfolder for the rest",
			]);
			const folders = block(res.stdout, "folders");
			expect(folders).toHaveLength(500);
			expect(folders[0]).toBe("./\ttotal=502\tdirect=1");
		},
		TIMEOUT,
	);

	it(
		"a git ls-files failure is broken, never an empty count",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			put(dir, ".git/index", "not an index\n");
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toMatch(/^recon: broken: git ls-files failed: .+\n$/);
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);
});
