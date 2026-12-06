// tests/short-path.test.mjs — a Windows folder reached by its 8.3 short alias
// (`C:\Users\RUNNER~1\...`, as TEMP/TMP name it on GitHub Actions and for long or spaced
// usernames) is the same folder as its long name. git prints the long form, so a helper
// started in the short form must canonicalize its paths (skills/_shared/real-path.mjs)
// or it reads its own repository as "outside" (`../../RUNNER~1/...`) and drops files
// or reports broken. Windows only; skipped on a volume with 8.3 names turned off.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	longPath,
	realPath,
	realPosix,
	useRealCwd,
} from "../skills/_shared/real-path.mjs";
import { shortAliasOf } from "./helpers/short-alias.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STRUCTURAL = join(ROOT, "skills/_shared/structural.mjs");
const REPROVE = join(ROOT, "skills/_shared/reprove-red.mjs");
const REAL_PATH = join(ROOT, "skills/_shared/real-path.mjs");
const TEST_TIMEOUT = scaled(120_000);
const WINDOWS = process.platform === "win32";

const git = (cwd, ...args) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

const rgOnPath =
	spawnSync("rg", ["--version"], { stdio: "ignore" }).status === 0;

/** stdout, stderr and exit code of `node <script> ...args` run in `cwd`. */
const runIn = (cwd, script, args) => {
	const r = spawnSync(process.execPath, [script, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 60_000,
	});
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

describe.skipIf(!WINDOWS)("Windows 8.3 short paths", () => {
	let parent;
	let long;
	let short;
	beforeAll(() => {
		parent = mkdtempSync(join(tmpdir(), "odin-short-path-"));
		long = join(realPath(parent), "a folder with a long name");
		mkdirSync(long);
		short = shortAliasOf(long);
	});
	afterAll(() => {
		if (parent) rmSync(parent, { recursive: true, force: true });
	});
	/** Skips the test, saying why, when the volume makes no 8.3 names. */
	const needShortNames = (ctx) => {
		if (short.toLowerCase() === long.toLowerCase())
			ctx.skip("8.3 short names are turned off on this volume");
	};

	it("realPath and longPath map the short alias to the long name, a missing child too", (ctx) => {
		needShortNames(ctx);
		expect(short).toContain("~");
		expect(realPath(short)).toBe(long);
		expect(longPath(short)).toBe(long);
		expect(realPosix(short)).toBe(long.replaceAll("\\", "/"));
		const child = join("not-yet", "made.txt");
		expect(realPath(join(short, child))).toBe(join(long, child));
		expect(longPath(join(short, child))).toBe(join(long, child));
	});

	it("useRealCwd moves a process started in the short alias to the long name", (ctx) => {
		needShortNames(ctx);
		const script = join(long, "cwd.mjs");
		writeFileSync(
			script,
			`import { useRealCwd } from ${JSON.stringify(`file:///${REAL_PATH.replaceAll("\\", "/")}`)};\nconst back = useRealCwd();\nconsole.log(JSON.stringify({ back, cwd: process.cwd() }));\n`,
		);
		const { stdout } = runIn(short, script, []);
		expect(JSON.parse(stdout)).toEqual({ back: long, cwd: long });
		// In this process the cwd is already canonical: a no-op.
		expect(useRealCwd()).toBe(realPath(process.cwd()));
	});

	describe("helpers run from the short alias of a repository", () => {
		let repo;
		let shortRepo;
		let slice;
		beforeAll(() => {
			repo = join(long, "repo");
			mkdirSync(repo);
			git(repo, "init", "-q", "-b", "main");
			git(repo, "config", "user.email", "s@example.invalid");
			git(repo, "config", "user.name", "s");
			git(repo, "config", "core.autocrlf", "false");
			writeFileSync(join(repo, "a.ts"), "export const marker = 1;\n");
			writeFileSync(
				join(repo, "run.mjs"),
				'import { resolve } from "node:path";\nimport { pathToFileURL } from "node:url";\nfor (const p of process.argv.slice(2)) await import(pathToFileURL(resolve(p)).href);\n',
			);
			git(repo, "add", "-A");
			git(repo, "commit", "-q", "-m", "base");
			mkdirSync(join(repo, "tests"));
			writeFileSync(
				join(repo, "tests/a.test.mjs"),
				'throw new Error("red");\n',
			);
			git(repo, "add", "-A");
			git(repo, "commit", "-q", "-m", "slice");
			slice = git(repo, "rev-parse", "HEAD");
			shortRepo = join(short, "repo");
		});

		it.skipIf(!rgOnPath)(
			"structural.mjs finds the same hit from the short alias as from the long name",
			(ctx) => {
				needShortNames(ctx);
				const args = ["--tool", "rg", "--pattern", "marker", "."];
				const fromLong = runIn(repo, STRUCTURAL, args);
				const fromShort = runIn(shortRepo, STRUCTURAL, args);
				expect(fromLong.stdout).toMatch(/^matches: 1$/m);
				expect(fromLong.stdout).toMatch(/^a\.ts:1\t/m);
				expect(fromShort.stdout).toBe(fromLong.stdout);
			},
			TEST_TIMEOUT,
		);

		it(
			"reprove-red re-proves the same red from the short alias as from the long name",
			(ctx) => {
				needShortNames(ctx);
				const args = [
					"--commit",
					slice,
					"--",
					process.execPath,
					"run.mjs",
					"{tests}",
				];
				const fromLong = runIn(repo, REPROVE, args);
				const fromShort = runIn(shortRepo, REPROVE, args);
				expect(fromLong.stderr).toBe("");
				expect(fromLong.stdout).toMatch(/^result: red$/m);
				expect(fromShort.stderr).toBe("");
				expect(fromShort.status).toBe(fromLong.status);
				expect(fromShort.stdout).toBe(fromLong.stdout);
			},
			TEST_TIMEOUT,
		);
	});
});
