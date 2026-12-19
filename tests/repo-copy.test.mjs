// tests/repo-copy.test.mjs: the fixture repositories written out from one git made
// (helpers/repo-copy.ts) are whole, separate repositories.

import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git } from "./helpers/git-fixtures.mjs";
import { headOf, repoCopy } from "./helpers/repo-copy.ts";
import { put, temps } from "./helpers/status.mjs";

const { temp, clean } = temps("odin-repo-copy-test-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

let built = 0;
const build = (dir) => {
	built += 1;
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	put(dir, "src/deep/a.txt", "a\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	return { head: git(dir, "rev-parse", "HEAD") };
};

describe("repoCopy", () => {
	it("git runs once, and each copy is a whole, clean repository with the same commit", () => {
		const [one, two] = [temp(), temp()];
		const before = built;
		const made = [one, two].map((dir) => repoCopy("whole", dir, build));
		expect(built - before).toBe(1);
		for (const [i, dir] of [one, two].entries()) {
			expect(git(dir, "rev-parse", "HEAD")).toBe(made[i].head);
			expect(git(dir, "status", "--porcelain")).toBe("");
			expect(git(dir, "fsck", "--full", "--strict")).toBe("");
			expect(git(dir, "show", "HEAD:src/deep/a.txt")).toBe("a");
		}
	});

	it("a change in one copy reaches neither another copy nor a later one", () => {
		const [one, two, later] = [temp(), temp(), temp()];
		const { head } = repoCopy("separate", one, build);
		repoCopy("separate", two, build);
		appendFileSync(join(one, "src/deep/a.txt"), "more\n");
		git(one, "commit", "-qam", "more");
		git(one, "config", "user.name", "other");
		repoCopy("separate", later, build);
		for (const dir of [two, later]) {
			expect(git(dir, "rev-parse", "HEAD")).toBe(head);
			expect(git(dir, "config", "user.name")).toBe("p");
			expect(git(dir, "status", "--porcelain")).toBe("");
		}
	});

	it("a build that fails throws each time and is never kept", () => {
		const dir = temp();
		const fail = () => {
			throw new Error("no git here");
		};
		expect(() => repoCopy("fails", dir, fail)).toThrow("no git here");
		expect(() => repoCopy("fails", dir, fail)).toThrow("no git here");
		expect(existsSync(join(dir, ".git"))).toBe(false);
		expect(repoCopy("fails", dir, build).head).toMatch(/^[0-9a-f]{40}$/);
	});

	it("other git settings in the environment build another repository", () => {
		const before = built;
		const { head } = repoCopy("settings", temp(), build);
		vi.stubEnv("GIT_AUTHOR_NAME", "someone else");
		const dir = temp();
		expect(repoCopy("settings", dir, build).head).not.toBe(head);
		expect(git(dir, "log", "-1", "--format=%an")).toBe("someone else");
		expect(built - before).toBe(2);
	});

	it.each([
		["on a branch", (dir) => git(dir, "commit", "-q", "--allow-empty", "-mx")],
		["detached", (dir) => git(dir, "checkout", "-q", "--detach")],
		["with packed branches", (dir) => git(dir, "pack-refs", "--all")],
	])("headOf gives the commit git gives: %s", (_name, change) => {
		const dir = temp();
		repoCopy("head", dir, build);
		change(dir);
		expect(headOf(dir)).toBe(git(dir, "rev-parse", "HEAD"));
	});

	it("headOf gives a linked worktree its own commit", () => {
		const [dir, beside] = [temp(), temp()];
		repoCopy("head", dir, build);
		const tree = join(beside, "tree");
		git(dir, "worktree", "add", "-q", "-b", "side", tree);
		git(tree, "commit", "-q", "--allow-empty", "-m", "side");
		expect(headOf(tree)).toBe(git(tree, "rev-parse", "HEAD"));
		expect(headOf(tree)).not.toBe(headOf(dir));
	});

	it("a folder that is a repository already is built on in place", () => {
		const dir = temp();
		const { head } = repoCopy("in place", dir, build);
		writeFileSync(join(dir, "kept.txt"), "x");
		const again = repoCopy("in place", dir, (at) => {
			expect(at).toBe(dir);
			return git(at, "rev-parse", "HEAD");
		});
		expect(again).toBe(head);
		expect(existsSync(join(dir, "kept.txt"))).toBe(true);
	});
});
