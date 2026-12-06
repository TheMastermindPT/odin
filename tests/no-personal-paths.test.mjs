// tests/no-personal-paths.test.mjs — the public repository holds no path into one
// person's home folder. Fixtures use neutral names (dev, runneradmin, RUNNER~1); eval
// checkouts are named through ${ODIN_EVAL_HOME} (evals/harness/eval-home.mjs).
//
// The scan covers every file git would commit: tracked ones and untracked ones that are
// not ignored, so a new file is caught before its first commit. Every home path in this
// file is built from parts at run time, so the file itself never holds one.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { HOME_PATH, NEUTRAL } from "../skills/_shared/home-path.mjs";
import { committableFiles } from "./helpers/committable-files.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "tests/no-personal-paths.test.mjs"; // its own examples name home folders
const TMP = mkdtempSync(join(tmpdir(), "odin-personal-paths-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** A home path joined from its parts, e.g. home("C:", "Users", "alice"). */
const home = (...parts) => parts.join("/");

const personalPaths = (path, text) =>
	text
		.split(/\r?\n/)
		.flatMap((line, i) =>
			[...line.matchAll(HOME_PATH)]
				.filter(([, name]) => !NEUTRAL.has(name.toLowerCase()))
				.map((m) => `${path}:${i + 1}: ${m[0]}`),
		);

/** Every personal home path in the committable text files under `root`, as
    `path:line: match`, skipping `skip` and binary files. */
const scanRepo = (root, skip = SELF) =>
	committableFiles(root)
		.filter((path) => path !== skip)
		.flatMap((path) => {
			const text = readFileSync(join(root, path), "utf-8");
			return text.includes("\0") ? [] : personalPaths(path, text);
		});

describe("no personal paths", () => {
	it("finds home-folder paths and ignores neutral fixture names", () => {
		const alice = home("C:", "Users", "alice");
		const dev = home("/c", "Users", "dev");
		const bob = home("", "home", "bob");
		expect(personalPaths("f", `${alice}/x\n${dev}/y\n${bob}/z\n`)).toEqual([
			`f:1: ${alice}`,
			`f:3: ${bob}`,
		]);
		expect(personalPaths("f", "C:UsersRUNNER~1AppData")).toEqual([]);
	});

	it(
		"scans tracked and untracked files, never ignored or deleted ones",
		() => {
			const repo = initRepo(join(TMP, "scan"));
			const zed = home("C:", "Users", "zed");
			writeFileSync(join(repo, "gone.txt"), `${zed}\n`);
			git(repo, "add", "gone.txt");
			git(repo, "commit", "-q", "-m", "gone");
			rmSync(join(repo, "gone.txt"));
			writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
			writeFileSync(join(repo, "ignored.txt"), `${zed}\n`);
			writeFileSync(join(repo, "untracked.txt"), `clean\n${zed}/x\n`);
			expect(scanRepo(repo)).toEqual([`untracked.txt:2: ${zed}`]);
			rmSync(join(repo, "untracked.txt"));
			expect(scanRepo(repo)).toEqual([]);
		},
		scaled(60_000),
	);

	it(
		"no committable file names a path into a person's home folder",
		() => {
			const hits = scanRepo(ROOT);
			expect(hits, hits.join("\n")).toEqual([]);
		},
		scaled(60_000),
	);
});
