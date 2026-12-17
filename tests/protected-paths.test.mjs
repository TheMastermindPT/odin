// tests/protected-paths.test.mjs — the protected-path rules
// (hooks/_protected-paths.mjs) and the shared path spellings
// (hooks/_path-spelling.mjs), with the platform and the file system faults that
// differ between systems injected, so every system runs the same cases.
//
//   npx vitest run tests/protected-paths.test.mjs

import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// A path through a file fails with ENOTDIR on Linux and macOS, ENOENT on
// Windows: inject the Linux fault for any path holding `afile/`.
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal();
	const lstatSync = (path, options) => {
		if (/afile[\\/]/.test(String(path))) {
			const error = new Error(`ENOTDIR: not a directory, lstat '${path}'`);
			error.code = "ENOTDIR";
			throw error;
		}
		return fs.lstatSync(path, options);
	};
	return { ...fs, default: { ...fs, lstatSync }, lstatSync };
});

const { protectedInsideKind, protectedPartsKind } = await import(
	"../hooks/_protected-paths.mjs"
);
const { spelledPath } = await import("../hooks/_path-spelling.mjs");

describe("protected paths", () => {
	it("judges a folder that is really a file as holding nothing, without throwing", () => {
		const file = join(homedir(), "no-such-dir", "afile");
		expect(() => protectedInsideKind(file)).not.toThrow();
		expect(protectedInsideKind(file)).toBeNull();
	});

	it("matches Claude Code configuration and hook folders in any case on every system", () => {
		expect(
			[
				"repo/.CLAUDE/settings.local.json",
				"repo/.Claude/agents/a.md",
				"repo/.HUSKY/pre-commit",
				"repo/.MCP.json",
			].filter((path) => protectedPartsKind(path) === null),
		).toEqual([]);
		expect(protectedPartsKind("repo/.claude/projects/p/memory.md")).toBeNull();
	});
});

describe("path spellings", () => {
	it("reads a backslash after a home spelling as a folder separator on every system", () => {
		for (const platform of ["linux", "darwin", "win32"])
			expect(spelledPath("$env:USERPROFILE\\a b\\c.yml", platform)).toBe(
				`${homedir()}/a b/c.yml`,
			);
	});

	it("reads a Git Bash or WSL drive path only on Windows", () => {
		expect(spelledPath("/c/Users/x", "win32")).toBe("C:/Users/x");
		expect(spelledPath("/mnt/d/x", "win32")).toBe("D:/x");
		expect(spelledPath("/c/Users/x", "linux")).toBe("/c/Users/x");
	});
});
