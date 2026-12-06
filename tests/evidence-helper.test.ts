// evidence-helper.test.ts — W3 F3b B4 (Q88): tests/helpers/evidence.ts gives a test
// git on PATH without the real gh. When git's own PATH folder also holds a gh (as
// /usr/bin can), the folder handed out is a fresh one with a `git` shim to that git
// and no gh. On Windows a shim cannot stand in for git (Node finds only .exe/.com), so
// a shared folder there is a clear error, never a silent real gh.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanupEvidenceFixtures,
	gitPathDirs,
	tempDir,
} from "./helpers/evidence.ts";

afterEach(cleanupEvidenceFixtures);

const GH_NAMES = ["gh", "gh.exe", "gh.cmd", "gh.bat"];
const windows = process.platform === "win32";

describe("evidence helper: git on PATH without the real gh", () => {
	it("Q88: git's folder holding a gh is never handed out as it is", () => {
		const bin = join(tempDir("odin-q88-"), "bin");
		mkdirSync(bin, { recursive: true });
		const git = join(bin, windows ? "git.exe" : "git");
		writeFileSync(git, "");
		writeFileSync(join(bin, windows ? "gh.exe" : "gh"), "");
		if (windows) {
			expect(() => gitPathDirs(bin)).toThrow(/git and a gh share/);
			return;
		}
		const dirs = gitPathDirs(bin);
		expect(dirs).toHaveLength(1);
		const [dir = ""] = dirs;
		expect(dir).not.toBe(bin);
		expect(GH_NAMES.some((name) => existsSync(join(dir, name)))).toBe(false);
		expect(readFileSync(join(dir, "git"), "utf-8")).toContain(`"${git}"`);
	});

	it("a git folder with no gh is handed out as it is", () => {
		const bin = join(tempDir("odin-q88-"), "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, windows ? "git.exe" : "git"), "");
		expect(gitPathDirs(bin)).toEqual([bin]);
	});
});
