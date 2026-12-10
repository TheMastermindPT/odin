// tests/annotate-recon.test.mjs: annotate's deterministic recon helper. It counts the
// files git sees under a target folder (exact, .gitignore-aware) and reads the
// manifests there, so the skill never asks an agent to estimate counts or guess
// frameworks. Every broken case (no repository, a manifest that does not parse) is a
// distinct diagnostic and a non-zero exit, never an empty answer.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "skills", "annotate", "_helpers", "recon.mjs");
const TIMEOUT = scaled(60_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-recon-"));
	dirs.push(dir);
	return dir;
};

const put = (root, rel, text = "x\n") => {
	const file = join(root, ...rel.split("/"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A committed repository holding `files` (path -> text). */
const repoWith = (files) => {
	const dir = initRepo(join(tempDir(), "repo"));
	for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "fixture");
	return dir;
};

const reconWith = (extra, cwd, ...args) =>
	spawnSync(process.execPath, [HELPER, ...args], {
		cwd,
		encoding: "utf-8",
		// A temp folder must never be read as inside some enclosing repository.
		env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(cwd), ...extra },
	});
const recon = (cwd, ...args) => reconWith({}, cwd, ...args);

/** The rows of a `---<label>---` block. */
const block = (stdout, label) => {
	const lines = stdout.replace(/\r\n/g, "\n").split("\n");
	const start = lines.indexOf(`---${label}---`);
	if (start < 0) return [];
	const rows = [];
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith("---")) break;
		if (line.trim()) rows.push(line);
	}
	return rows;
};

const header = (stdout, key) =>
	stdout
		.split("\n")
		.find((line) => line.startsWith(`${key}:`))
		?.slice(key.length + 1)
		.trim();

const many = (folder, count) =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`${folder}/f${i}.ts`,
			`export const v${i} = ${i};\n`,
		]),
	);

describe("recon: folder counts", () => {
	it(
		"counts a folder with 150+ tracked files exactly, with recursive totals",
		() => {
			const dir = repoWith({ ...many("src/big", 163), "src/top.ts": "x\n" });
			const res = recon(dir, ".");
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "status")).toBe("ok");
			expect(header(res.stdout, "files")).toBe("165");
			const folders = block(res.stdout, "folders");
			expect(folders).toContain("./\ttotal=165\tdirect=1");
			expect(folders).toContain("src/\ttotal=164\tdirect=1");
			expect(folders).toContain("src/big/\ttotal=163\tdirect=163");
		},
		TIMEOUT,
	);

	it(
		"leaves an ignored folder out, even when it holds files",
		() => {
			const dir = repoWith({
				".gitignore": "dist/\n",
				"src/a.ts": "x\n",
			});
			put(dir, "dist/bundle.js");
			put(dir, "dist/deep/chunk.js");
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			const folders = block(res.stdout, "folders");
			expect(folders.filter((row) => row.startsWith("dist/"))).toEqual([]);
			expect(folders).toContain("src/\ttotal=1\tdirect=1");
		},
		TIMEOUT,
	);

	it(
		"counts a new file git does not ignore and drops a tracked file deleted from disk",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n", "src/gone.ts": "x\n" });
			put(dir, "src/new.ts");
			rmSync(join(dir, "src", "gone.ts"));
			const res = recon(dir, ".");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "untracked")).toBe("1");
			expect(block(res.stdout, "folders")).toContain("src/\ttotal=2\tdirect=2");
		},
		TIMEOUT,
	);

	it(
		"scopes the rows to a subfolder target, named from the repository root",
		() => {
			const dir = repoWith({ ...many("pkg/app/src", 12), "other/b.ts": "x\n" });
			const res = recon(dir, "pkg/app");
			expect(res.status).toBe(0);
			expect(header(res.stdout, "target")).toBe("pkg/app");
			const folders = block(res.stdout, "folders");
			expect(folders).toEqual([
				"pkg/app/\ttotal=12\tdirect=0",
				"pkg/app/src/\ttotal=12\tdirect=12",
			]);
		},
		TIMEOUT,
	);
});

describe("recon: a target it cannot count is broken, never estimated", () => {
	it(
		"outside a git repository: a distinct diagnostic, exit 1, no folder rows",
		() => {
			const dir = tempDir();
			put(dir, "src/a.ts");
			const res = recon(dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: not a git repository: .\n");
			expect(header(res.stdout, "status")).toBe("broken");
			expect(header(res.stdout, "files")).toBeUndefined();
			expect(block(res.stdout, "folders")).toEqual([]);
			expect(block(res.stdout, "diagnostics")).toEqual([
				"broken\ttarget\tnot a git repository: .",
			]);
		},
		TIMEOUT,
	);

	it(
		"git that cannot run is its own diagnostic, not an empty repository",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = reconWith({ PATH: "", Path: "" }, dir, ".");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe(
				"recon: broken: git is not installed or not on PATH\n",
			);
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a missing target is its own diagnostic, not an empty count",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			const res = recon(dir, "nope");
			expect(res.status).toBe(1);
			expect(res.stderr).toBe("recon: broken: target not found: nope\n");
			expect(block(res.stdout, "folders")).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"more than one target, or a flag, is a usage error (exit 2)",
		() => {
			const dir = repoWith({ "src/a.ts": "x\n" });
			for (const args of [["src", "other"], ["--json"]]) {
				const res = recon(dir, ...args);
				expect(res.status).toBe(2);
				expect(res.stderr).toMatch(/^recon: usage: /);
				expect(res.stdout).toBe("");
			}
		},
		TIMEOUT,
	);
});
