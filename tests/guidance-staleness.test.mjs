// tests/guidance-staleness.test.mjs — src/guidance-staleness.ts, the git-only staleness
// of the guidance files (AGENTS.md, CLAUDE.md at any depth; .odin/guidance/**/
// architecture.md on disk). No state file: each file's last commit is compared to HEAD.
// A folder counts the commits since that touch it (its own guide and any subfolder with
// its own guide left out); the root counts only the commits that touch a manifest or add
// or remove a top-level entry. An uncommitted file says so, a gitignored never-committed
// one is unknown (not tracked in git), and a dangling link is broken, never absent.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { guidanceCheck } from "../src/doctor-checks.ts";
import {
	guidanceNote,
	guidanceStaleness,
	NOT_TRACKED,
} from "../src/guidance-staleness.ts";
import { cleanupZoo, zooFolder, zooRepo } from "./fixtures/zoo/repo.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);

afterEach(cleanupZoo);

/** A repository with a committed base: `files` (`{ path: text }`) plus a README. */
const repoWith = (files) => {
	const repo = zooRepo();
	repo.put("README.md", "# app\n");
	for (const [path, text] of Object.entries(files)) repo.put(path, text);
	repo.commit("base");
	return repo;
};

/** `n` commits, each changing `path` (a new line every time). */
const commitsTo = (repo, path, n) => {
	for (let i = 0; i < n; i++) {
		repo.put(path, `export const v = ${i};\n`);
		repo.commit(`change ${path} ${i}`);
	}
};

const files = (root) => {
	const report = guidanceStaleness(root);
	if (report.status !== "ok") throw new Error(`unknown: ${report.why}`);
	return report.files;
};
const fileAt = (root, path) => files(root).find((f) => f.path === path);

describe("guidance staleness: discovery", () => {
	it(
		"lists AGENTS.md and CLAUDE.md at any depth, skipping a CLAUDE.md shim",
		() => {
			const repo = repoWith({
				"AGENTS.md": "# root\n",
				"CLAUDE.md": "@AGENTS.md\n",
				"src/CLAUDE.md": "# src rules\n",
				"src/deep/AGENTS.md": "# deep\n",
			});
			expect(
				files(repo.dir).map(({ path, kind, folder }) => [path, kind, folder]),
			).toEqual([
				["AGENTS.md", "agents", ""],
				["src/CLAUDE.md", "claude", "src"],
				["src/deep/AGENTS.md", "agents", "src/deep"],
			]);
		},
		TIMEOUT,
	);

	it(
		"a repository without guidance files lists none",
		() => {
			const repo = repoWith({ "src/a.ts": "1\n" });
			expect(files(repo.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it("outside git the report is unknown, never fresh", () => {
		const report = guidanceStaleness(zooFolder());
		expect(report.status).toBe("unknown");
		expect(report.why).toMatch(/not a git repository/);
	});
});

describe("guidance staleness: per file", () => {
	it(
		"pin 3: a committed guide with 25 commits since in its folder is stale 25, with the refresh scope",
		() => {
			const repo = repoWith({ "src/AGENTS.md": "# src\n", "src/a.ts": "0\n" });
			commitsTo(repo, "src/a.ts", 25);
			const file = fileAt(repo.dir, "src/AGENTS.md");
			expect(file).toMatchObject({
				kind: "agents",
				folder: "src",
				state: "stale",
				commits: 25,
				threshold: 20,
			});
			expect(file.scope).toMatch(/src\/a\.ts/);
			expect(guidanceNote(file)).toBe(" (stale: 25 commits)");
		},
		TIMEOUT,
	);

	it(
		"20 commits is the threshold itself: fresh; a subfolder with its own guide is left out",
		() => {
			const repo = repoWith({
				"src/AGENTS.md": "# src\n",
				"src/a.ts": "0\n",
				"src/sub/AGENTS.md": "# sub\n",
				"src/sub/b.ts": "0\n",
			});
			commitsTo(repo, "src/a.ts", 20);
			commitsTo(repo, "src/sub/b.ts", 5);
			expect(fileAt(repo.dir, "src/AGENTS.md")).toMatchObject({
				state: "fresh",
				commits: 20,
			});
			expect(fileAt(repo.dir, "src/sub/AGENTS.md")).toMatchObject({
				state: "fresh",
				commits: 5,
			});
			expect(guidanceNote(fileAt(repo.dir, "src/AGENTS.md"))).toBe("");
		},
		TIMEOUT,
	);

	it(
		"pin 4: a root with 30 commits, only 2 of them manifest or top-level, is fresh",
		() => {
			const repo = repoWith({ "AGENTS.md": "# root\n", "src/a.ts": "0\n" });
			commitsTo(repo, "src/a.ts", 28);
			repo.put("package.json", "{}\n");
			repo.commit("a manifest");
			repo.put("docs/x.md", "x\n");
			repo.commit("a new top-level folder");
			expect(fileAt(repo.dir, "AGENTS.md")).toMatchObject({
				folder: "",
				state: "fresh",
				commits: 2,
				threshold: 5,
			});
		},
		TIMEOUT,
	);

	it(
		"the root goes stale past root_stale_after manifest or top-level commits",
		() => {
			const repo = repoWith({ "CLAUDE.md": "# root\n" });
			for (let i = 0; i < 3; i++) {
				repo.put(`top${i}.txt`, "x\n");
				repo.commit(`add top ${i}`);
				repo.put(`pkg${i}/package.json`, "{}\n");
				repo.commit(`add manifest ${i}`);
			}
			expect(fileAt(repo.dir, "CLAUDE.md")).toMatchObject({
				kind: "claude",
				state: "stale",
				commits: 6,
				threshold: 5,
			});
		},
		TIMEOUT,
	);

	it(
		"pin 5: an uncommitted edit, or a new untracked guide, is uncommitted",
		() => {
			const repo = repoWith({ "src/AGENTS.md": "# src\n" });
			appendFileSync(join(repo.dir, "src", "AGENTS.md"), "more\n");
			repo.put("lib/CLAUDE.md", "# lib\n");
			expect(fileAt(repo.dir, "src/AGENTS.md").state).toBe("uncommitted");
			expect(fileAt(repo.dir, "lib/CLAUDE.md").state).toBe("uncommitted");
			expect(guidanceNote(fileAt(repo.dir, "src/AGENTS.md"))).toBe(
				" (uncommitted)",
			);
		},
		TIMEOUT,
	);

	it(
		"pin 6: a gitignored, never-committed shadow file is unknown: not tracked in git",
		() => {
			const repo = repoWith({ ".gitignore": ".odin/\n" });
			repo.put(".odin/guidance/src/architecture.md", "# src\n");
			expect(fileAt(repo.dir, ".odin/guidance/src/architecture.md")).toEqual({
				path: ".odin/guidance/src/architecture.md",
				kind: "shadow",
				folder: "src",
				state: "unknown",
				threshold: 20,
				why: NOT_TRACKED,
			});
			expect(NOT_TRACKED).toBe("not tracked in git");
		},
		TIMEOUT,
	);

	it(
		"a committed shadow file counts the commits to its source folder",
		() => {
			const repo = repoWith({
				".odin/guidance/architecture.md": "# root\n",
				".odin/guidance/src/architecture.md": "# src\n",
				"src/a.ts": "0\n",
			});
			commitsTo(repo, "src/a.ts", 3);
			expect(
				fileAt(repo.dir, ".odin/guidance/src/architecture.md"),
			).toMatchObject({ folder: "src", state: "fresh", commits: 3 });
			expect(fileAt(repo.dir, ".odin/guidance/architecture.md")).toMatchObject({
				folder: "",
				commits: 0,
				threshold: 5,
			});
		},
		TIMEOUT,
	);

	it(
		"G18 pin: a shadow file two levels down describes its folder",
		() => {
			const repo = repoWith({
				".odin/guidance/src/a/architecture.md": "# a\n",
				".odin/guidance/src/a/notes.md": "# not guidance\n",
				"src/a/x.ts": "0\n",
			});
			expect(
				files(repo.dir).map(({ path, kind, folder }) => [path, kind, folder]),
			).toEqual([[".odin/guidance/src/a/architecture.md", "shadow", "src/a"]]);
		},
		TIMEOUT,
	);

	it(
		"pin 7: a dangling guidance link is broken (unknown), never absent",
		(ctx) => {
			const repo = repoWith({ ".gitignore": ".odin/\n" });
			mkdirSync(join(repo.dir, ".odin", "guidance", "src"), {
				recursive: true,
			});
			const skip = danglingLink(
				join(repo.dir, ".odin", "guidance", "src", "architecture.md"),
			);
			if (skip) ctx.skip(skip);
			const file = fileAt(repo.dir, ".odin/guidance/src/architecture.md");
			expect(file).toMatchObject({ kind: "shadow", state: "unknown" });
			expect(file.why).toMatch(/broken link/);
		},
		TIMEOUT,
	);
});

describe("guidance staleness: thresholds", () => {
	it(
		"pin 12: stale_after and root_stale_after come from .odin/config.json",
		() => {
			const repo = repoWith({
				".odin/config.json": JSON.stringify({
					version: 1,
					guidance: { stale_after: 2, root_stale_after: 1 },
				}),
				"AGENTS.md": "# root\n",
				"src/AGENTS.md": "# src\n",
				"src/a.ts": "0\n",
			});
			commitsTo(repo, "src/a.ts", 3);
			repo.put("package.json", "{}\n");
			repo.put("Makefile", "all:\n");
			repo.commit("two root changes in one commit");
			repo.put("go.mod", "module x\n");
			repo.commit("a second root change");
			expect(fileAt(repo.dir, "src/AGENTS.md")).toMatchObject({
				state: "stale",
				commits: 3,
				threshold: 2,
			});
			expect(fileAt(repo.dir, "AGENTS.md")).toMatchObject({
				state: "stale",
				commits: 2,
				threshold: 1,
			});
		},
		TIMEOUT,
	);

	it(
		"a config git or the reader cannot use makes the report unknown, never fresh",
		() => {
			const repo = repoWith({
				".odin/config.json": JSON.stringify({
					version: 1,
					guidance: { stale_after: 0 },
				}),
				"AGENTS.md": "# root\n",
			});
			const report = guidanceStaleness(repo.dir);
			expect(report.status).toBe("unknown");
			expect(report.why).toMatch(/guidance\.stale_after/);
		},
		TIMEOUT,
	);
});

describe("guidance staleness: a broken read is never fresh or ok (W3 F3b B3)", () => {
	it(
		"Q72: an unborn branch keeps a gitignored file 'not tracked in git'; a HEAD that does not resolve is unknown, and doctor never ok",
		() => {
			const unborn = zooRepo();
			unborn.put(".gitignore", ".odin/\n");
			unborn.put(".odin/guidance/src/architecture.md", "# src\n");
			expect(
				fileAt(unborn.dir, ".odin/guidance/src/architecture.md"),
			).toMatchObject({ state: "unknown", why: NOT_TRACKED });
			const broken = repoWith({ ".gitignore": ".odin/\n" });
			broken.put(".odin/guidance/src/architecture.md", "# src\n");
			const ref = broken.git("rev-parse", "--git-path", "refs/heads/main");
			writeFileSync(join(broken.dir, ref), "not-a-sha\n");
			const report = guidanceStaleness(broken.dir);
			expect(report.status).toBe("unknown");
			expect(report.why).toMatch(/HEAD/);
			expect(guidanceCheck(report).status).not.toBe("ok");
		},
		TIMEOUT,
	);

	it("Q82: a per-file unknown staleness is noted beside the rule file, never like fresh", () => {
		const file = {
			path: "src/AGENTS.md",
			kind: "agents",
			folder: "src",
			state: "unknown",
			threshold: 20,
			why: "cannot read the history of src/AGENTS.md",
		};
		expect(guidanceNote(file)).toBe(
			" (staleness unknown: cannot read the history of src/AGENTS.md)",
		);
	});
});
