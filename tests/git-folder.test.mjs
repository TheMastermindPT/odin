// tests/git-folder.test.mjs — unit tests for hooks/_git-folder.mjs (W4 fix 1
// round 2): how many git queries a file write costs (CV6), and what a git that
// cannot answer gives (seam 2, CV9). runGit is wrapped so each call is counted;
// the real git still answers unless the git time budget is spent.

import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { limitGitTime, runGit } from "../hooks/_git-branch.mjs";
import {
	fileWriteVerdict,
	gitWriteVerdict,
	newGitWrites,
	noteWrite,
} from "../hooks/_git-folder.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";

vi.mock("../hooks/_git-branch.mjs", async (importOriginal) => {
	const actual = await importOriginal();
	return { ...actual, runGit: vi.fn(actual.runGit) };
});

const root = mkdtempSync(join(tmpdir(), "odin-gf-")).replaceAll("\\", "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const ok = initRepo(`${root}/ok`);
const sep = `${root}/sep`;
const sepGit = `${root}/sep-gitdir`;
git(root, "init", "-q", "-b", "main", "--separate-git-dir", sepGit, sep);

// The same folders through a link (macOS's /var -> /private/var, or any repository
// reached through a symlink): git names them by their real path, the hook input by the
// link. A junction on Windows, which needs no admin; the type is ignored elsewhere.
const linkHome = mkdtempSync(join(tmpdir(), "odin-gf-link-"));
afterAll(() => rmSync(linkHome, { recursive: true, force: true }));
const link = join(linkHome, "root").replaceAll("\\", "/");
symlinkSync(root, link, "junction");

const toPath = (dir, value) => resolve(dir, value);
const NO_BUDGET = 0;
const FULL_BUDGET = 60_000;

/** The verdict on a shell write of `value` from `cwd`. */
function shellVerdict(value, cwd) {
	const writes = newGitWrites();
	noteWrite(writes, { value, keepsOdin: true }, { dir: cwd }, toPath);
	return gitWriteVerdict(writes, cwd);
}

beforeEach(() => {
	limitGitTime(FULL_BUDGET);
	vi.mocked(runGit).mockClear();
});

describe("_git-folder", () => {
	it("CV6: a write in a plain clone runs no git; one in a separate-git-dir clone runs git once", () => {
		expect(fileWriteVerdict(`${ok}/src/a.ts`, ok, toPath)).toBeNull();
		expect(vi.mocked(runGit)).toHaveBeenCalledTimes(0);
		expect(fileWriteVerdict(`${sep}/src/a.ts`, sep, toPath)).toBeNull();
		expect(vi.mocked(runGit)).toHaveBeenCalledTimes(1);
	});

	it("CV9 and seam 2: a git that cannot answer makes a possible git-folder write broken", () => {
		limitGitTime(NO_BUDGET);
		const file = fileWriteVerdict(`${sepGit}/config`, sep, toPath);
		expect(file).toEqual({
			broken: expect.stringContaining("git could not run"),
		});
		const shell = shellVerdict("../sep-gitdir/config", sep);
		expect(shell).toEqual({
			broken: expect.stringContaining("git could not run"),
		});
		// A definite `.git` write still names its path, git or no git.
		expect(shellVerdict(".git/config", ok)).toEqual({ path: ".git/config" });
	});

	it("a git folder reached through a symlinked path still asks (W4 macOS CI)", () => {
		const viaLink = { sep: `${link}/sep`, sepGit: `${link}/sep-gitdir` };
		expect(
			fileWriteVerdict(`${viaLink.sepGit}/config`, viaLink.sep, toPath),
		).toEqual({ path: `${viaLink.sepGit}/config` });
		expect(shellVerdict("../sep-gitdir/config", viaLink.sep)).toEqual({
			path: "../sep-gitdir/config",
		});
		expect(shellVerdict("HEAD", viaLink.sepGit)).toEqual({ path: "HEAD" });
		// Mixed spellings: a real path from the linked cwd, a linked one from the real cwd.
		expect(fileWriteVerdict(`${sepGit}/config`, viaLink.sep, toPath)).toEqual({
			path: `${sepGit}/config`,
		});
		expect(fileWriteVerdict(`${viaLink.sepGit}/HEAD`, sep, toPath)).toEqual({
			path: `${viaLink.sepGit}/HEAD`,
		});
		// The work tree itself, and a file not made yet, stay silent.
		expect(
			fileWriteVerdict(`${viaLink.sep}/f.txt`, viaLink.sep, toPath),
		).toBeNull();
		expect(shellVerdict("new/dir/out.txt", viaLink.sep)).toBeNull();
	});
});
