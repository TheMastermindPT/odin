// release-metadata.test.mjs: the release names one version everywhere, and no tracked
// file names the private development repository.
//
// package.json is the version `odin --version` prints; the plugin manifest must carry
// the same one, and the newest CHANGELOG.md entry must be that version. The private
// repository's name is built from parts here, so this file never names it itself.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf-8");
const json = (path) => JSON.parse(read(path));

describe("release version", () => {
	const version = json("package.json").version;

	it("package.json carries the release version", () => {
		expect(version).toBe("0.2.0");
	});

	it("the plugin manifest carries the same version", () => {
		expect(json(".claude-plugin/plugin.json").version).toBe(version);
	});

	it("the marketplace entry carries no version of its own, or the same one", () => {
		for (const plugin of json(".claude-plugin/marketplace.json").plugins)
			expect(plugin.version ?? version).toBe(version);
	});

	// An `## [Unreleased]` section above it holds work not yet released (W4 #2 S3).
	it("the newest released CHANGELOG.md entry is that version", () => {
		const first = read("CHANGELOG.md").match(
			/^## \[(?!Unreleased\])([^\]]+)\]/m,
		);
		expect(first?.[1]).toBe(version);
	});
});

describe("private repository name", () => {
	const PRIVATE = ["odin", "dev", "archive"].join("-");

	it("no tracked file names it", () => {
		// git grep exits 1 when nothing matches, 0 with the matching files, >1 when broken.
		const res = spawnSync("git", ["grep", "-l", "-I", "-i", "-F", PRIVATE], {
			cwd: ROOT,
			encoding: "utf-8",
		});
		expect(res.status, res.stderr).not.toBeGreaterThan(1);
		expect(res.stdout.split("\n").filter(Boolean)).toEqual([]);
	});
});
