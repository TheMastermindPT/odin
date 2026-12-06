// tests/no-context-mode-leftovers.test.mjs — Odin once let its agents use the Context
// Mode MCP server (ctx_index / ctx_search / ctx_execute_file) and auto-approved its
// tools. Odin no longer uses it, so no tracked file may still name the server or its
// tools. Only the server's own tool names count: an unrelated identifier that happens
// to start with `ctx_` is not a leftover.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "tests/no-context-mode-leftovers.test.mjs";

// The server's name in any spelling: "Context Mode", "context-mode", "context_mode".
const SERVER_NAME = /context[-_ ]?mode/i;
// The server's tool names, alone or at the end of an mcp__<server>__ prefix.
const TOOL_NAME =
	/(?<![A-Za-z0-9])ctx_(?:index|search|execute|execute_file|batch_execute|fetch_and_index|stats|purge|doctor|upgrade)(?![A-Za-z0-9_])/;

const mentionsContextMode = (line) =>
	SERVER_NAME.test(line) || TOOL_NAME.test(line);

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

describe("no Context Mode leftovers", () => {
	it("no tracked file names Context Mode or its tools", () => {
		const hits = [];
		for (const path of tracked()) {
			const bytes = readFileSync(join(ROOT, path));
			if (bytes.includes(0)) continue; // binary
			bytes
				.toString("utf-8")
				.split(/\r?\n/)
				.forEach((line, i) => {
					if (mentionsContextMode(line))
						hits.push(`${path}:${i + 1}: ${line.trim()}`);
				});
		}
		expect(hits).toEqual([]);
	});

	it.each([
		"Context Mode",
		"context-mode",
		"mcp__context-mode__ctx_execute_file",
		"mcp__plugin_context-mode_context-mode__ctx_search",
		"mcp__someserver__ctx_search",
		"run `ctx_index(` first",
		"ctx_batch_execute",
	])("flags %s", (line) => {
		expect(mentionsContextMode(line)).toBe(true);
	});

	it.each([
		"const ctx_value = 1;",
		"ctx_searchable",
		"myctx_search",
		"ctx_",
		"the context of the mode switch",
	])("does not flag %s", (line) => {
		expect(mentionsContextMode(line)).toBe(false);
	});
});
