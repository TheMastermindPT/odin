// tests/git-fixtures.test.mjs: regression checks for throwaway test git repositories.
// Both initRepo and zooRepo disable automatic gc and background maintenance so git
// commits do not spawn `git maintenance run --auto --detach` concurrently with
// read-only tree assertions.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupZoo, zooGitEnv, zooRepo } from "./fixtures/zoo/repo.mjs";
import { initRepo } from "./helpers/git-fixtures.mjs";

const dirs = [];

const makeDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-git-fixtures-"));
	dirs.push(dir);
	return dir;
};

const localConfig = (cwd, key) => {
	const res = spawnSync("git", ["config", "--local", "--get", key], {
		cwd,
		encoding: "utf-8",
		env: zooGitEnv(),
	});
	return res.status === 0 ? res.stdout.trim() : undefined;
};

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
	cleanupZoo();
});

describe("throwaway test repository git config", () => {
	it("initRepo disables gc.auto and maintenance.auto in local git config", () => {
		const dir = initRepo(join(makeDir(), "repo"));
		expect(localConfig(dir, "gc.auto")).toBe("0");
		expect(localConfig(dir, "maintenance.auto")).toBe("false");

		const unbornDir = initRepo(join(makeDir(), "unborn"), { unborn: true });
		expect(localConfig(unbornDir, "gc.auto")).toBe("0");
		expect(localConfig(unbornDir, "maintenance.auto")).toBe("false");
	});

	it("zooRepo disables gc.auto and maintenance.auto in local git config", () => {
		const repo = zooRepo();
		expect(localConfig(repo.dir, "gc.auto")).toBe("0");
		expect(localConfig(repo.dir, "maintenance.auto")).toBe("false");
	});
});
