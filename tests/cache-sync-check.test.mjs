// cache-sync-check.test.mjs — golden tests for the plugin-cache drift warning hook.
// Builds a throwaway plugin repo + fake cache root, feeds PostToolUse JSON on stdin, and
// asserts the warning fires exactly when a plugin-source file diverges from its cache copy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { shortAliasOf } from "./helpers/short-alias.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const SCRIPT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"scripts",
	"dev",
	"cache-sync-check.mjs",
);

function runHook(filePath, projectDir, cacheRoot) {
	const res = spawnSync("node", [SCRIPT], {
		input: JSON.stringify({ tool_input: { file_path: filePath } }),
		encoding: "utf-8",
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: projectDir,
			ODIN_CACHE_ROOT: cacheRoot ?? "",
		},
	});
	assert.equal(res.status, 0, `hook always exits 0: ${res.stderr}`);
	// What the hook told Claude ("" when it said nothing): Claude never reads an exit-0
	// hook's stderr.
	return toldClaude("PostToolUse", res.stdout);
}

describe("cache-sync-check", () => {
	it(
		"drift warning, cache-missing, scope + manifest gating",
		() => {
			const tmp = mkdtempSync(join(tmpdir(), "cache-sync-"));
			try {
				const repo = join(tmp, "repo");
				const cache = join(tmp, "cache", "odin-local", "odin", "9.9.9");
				mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
				writeFileSync(
					join(repo, ".claude-plugin", "plugin.json"),
					JSON.stringify({ name: "odin", version: "9.9.9" }),
				);
				mkdirSync(join(repo, "skills", "demo"), { recursive: true });
				mkdirSync(join(cache, "skills", "demo"), { recursive: true });
				writeFileSync(
					join(repo, "skills", "demo", "SKILL.md"),
					"same content\n",
				);
				writeFileSync(
					join(cache, "skills", "demo", "SKILL.md"),
					"same content\n",
				);

				// in sync -> silent
				assert.equal(
					runHook(join(repo, "skills", "demo", "SKILL.md"), repo, cache),
					"",
					"in-sync file is silent",
				);

				// cache diverges -> warning names the file and the cache path
				writeFileSync(
					join(cache, "skills", "demo", "SKILL.md"),
					"OLD content\n",
				);
				const warn = runHook(
					join(repo, "skills", "demo", "SKILL.md"),
					repo,
					cache,
				);
				assert.match(
					warn,
					/OUT OF SYNC for skills\/demo\/SKILL\.md/,
					`warning fires on drift: ${warn}`,
				);

				// missing in cache entirely -> warning (a new file was added but never synced)
				writeFileSync(
					join(repo, "skills", "demo", "new-ref.md"),
					"brand new\n",
				);
				assert.match(
					runHook(join(repo, "skills", "demo", "new-ref.md"), repo, cache),
					/OUT OF SYNC/,
					"cache-missing file warns",
				);

				// non-plugin-source path -> silent even when it has no cache counterpart
				writeFileSync(join(repo, "README.md"), "readme\n");
				assert.equal(
					runHook(join(repo, "README.md"), repo, cache),
					"",
					"non-plugin-source path is silent",
				);

				// repo without a plugin manifest -> silent (hook is a no-op outside plugin repos)
				const plain = join(tmp, "plain");
				mkdirSync(join(plain, "skills"), { recursive: true });
				writeFileSync(join(plain, "skills", "x.md"), "x\n");
				assert.equal(
					runHook(join(plain, "skills", "x.md"), plain, cache),
					"",
					"non-plugin repo is silent",
				);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	/** A plugin repo with `files` (repo-relative) and a cache whose copies differ. */
	const driftedRepo = (tmp, files) => {
		const repo = join(tmp, "plugin-repository");
		const cache = join(tmp, "cache", "odin-local", "odin", "9.9.9");
		mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
		writeFileSync(
			join(repo, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "odin", version: "9.9.9" }),
		);
		for (const file of files) {
			mkdirSync(dirname(join(repo, file)), { recursive: true });
			mkdirSync(dirname(join(cache, file)), { recursive: true });
			writeFileSync(join(repo, file), "new\n");
			writeFileSync(join(cache, file), "old\n");
		}
		return { repo, cache };
	};

	it(
		"src/ and bin/ are plugin source; the retired .claude/hooks/ is not",
		() => {
			const tmp = mkdtempSync(join(tmpdir(), "cache-sync-dirs-"));
			try {
				const files = ["src/cli.ts", "bin/odin", ".claude/hooks/old.mjs"];
				const { repo, cache } = driftedRepo(tmp, files);
				for (const file of ["src/cli.ts", "bin/odin"])
					assert.match(
						runHook(join(repo, file), repo, cache),
						/OUT OF SYNC/,
						`${file} drift warns`,
					);
				assert.equal(
					runHook(join(repo, ".claude/hooks/old.mjs"), repo, cache),
					"",
					".claude/hooks/ is not plugin source",
				);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it.skipIf(process.platform !== "win32")(
		"a project folder named by its 8.3 short alias still compares inside",
		() => {
			const tmp = mkdtempSync(join(tmpdir(), "cache-sync-short-"));
			try {
				const { repo, cache } = driftedRepo(tmp, ["skills/demo/SKILL.md"]);
				const short = shortAliasOf(repo);
				if (short.toLowerCase() === repo.toLowerCase()) return; // no 8.3 names here
				const file = join(repo, "skills", "demo", "SKILL.md");
				assert.match(
					runHook(file, short, cache),
					/OUT OF SYNC for skills\/demo\/SKILL\.md/,
					"short project folder, long file path",
				);
				assert.match(
					runHook(join(short, "skills", "demo", "SKILL.md"), repo, cache),
					/OUT OF SYNC for skills\/demo\/SKILL\.md/,
					"long project folder, short file path",
				);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
