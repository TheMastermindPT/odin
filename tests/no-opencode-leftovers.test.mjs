// tests/no-opencode-leftovers.test.mjs — Odin's seed carried an OpenCode port and its
// generated mirror (opencode/generated/); Odin ships neither, so no tracked file may
// still name them. A message field another host sends (`result`) stays accepted, but is
// described without naming the host.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isGenerated } from "../skills/_shared/source-vocab.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "tests/no-opencode-leftovers.test.mjs";

const gitFiles = (...args) =>
	execFileSync("git", ["ls-files", "-z", ...args], {
		cwd: ROOT,
		encoding: "utf-8",
	})
		.split("\0")
		.filter(Boolean);

/** Tracked files still on disk: one deleted in the worktree but not yet staged holds
    no text that could name anything. */
const tracked = () => {
	const deleted = new Set(gitFiles("--deleted"));
	return gitFiles().filter((path) => path !== SELF && !deleted.has(path));
};

describe("no OpenCode leftovers", () => {
	it("no tracked file names OpenCode", () => {
		const hits = [];
		for (const path of tracked()) {
			const bytes = readFileSync(join(ROOT, path));
			if (bytes.includes(0)) continue; // binary
			bytes
				.toString("utf-8")
				.split(/\r?\n/)
				.forEach((line, i) => {
					if (/opencode/i.test(line))
						hits.push(`${path}:${i + 1}: ${line.trim()}`);
				});
		}
		expect(hits).toEqual([]);
	});

	it("a folder named opencode/generated is reviewed like any other", () => {
		expect(isGenerated("opencode/generated/skills/a.md")).toBe(false);
	});
});
