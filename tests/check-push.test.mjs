// tests/check-push.test.mjs — `pnpm check:push` (scripts/dev/check-push.mjs): the change
// against the merge base with origin/main, the targeted test selection (changed tests,
// vitest related, tests that name a changed file), the fixed check order, and the
// broken cases (unreadable base, no usable temp folder). Git is real (temp repositories);
// pnpm, node and Vitest are faked through `exec` and `related`.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	changedFiles,
	checkPush,
	parseArgs,
	pickTempParent,
	selectTests,
} from "../scripts/dev/check-push.mjs";
import { REBASELINE } from "../scripts/dev/section-hashes.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TMP = mkdtempSync(join(tmpdir(), "odin-check-push-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
const TEST_TIMEOUT = scaled(60_000);
let repoCount = 0;

/** Writes `files` (path -> text) under `dir`. */
function put(dir, files) {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(dir, path, ".."), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
}

/** A repository whose `origin/main` holds `files`, checked out on a feature branch. */
function repoWith(files) {
	repoCount += 1;
	const dir = initRepo(join(TMP, `r${repoCount}`));
	put(dir, files);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
	git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
	git(dir, "switch", "-q", "-c", "feat/x");
	return dir;
}

/** Commits everything in `dir`. */
const commitAll = (dir) => {
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "change");
};

/** A spawnSync stand-in: real git, and every other command answered by `answer`
    (default: success). Records each non-git call. */
function fakeExec(answer = () => ({ status: 0 })) {
	const calls = [];
	const exec = (command, args = [], options = {}) => {
		if (command === "git") return spawnSync(command, args, options);
		const call = { command, args, options };
		calls.push(call);
		return answer(call);
	};
	return { exec, calls };
}

/** The text of a call, for matching: command and args joined. */
const line = (call) => [call.command, ...call.args].join(" ");

/** A checkPush run in `cwd`, collecting its output. */
async function run(cwd, options = {}) {
	const out = [];
	const err = [];
	const status = await checkPush({
		cwd,
		args: [],
		related: async () => new Map(),
		tempCandidates: [TMP],
		above: () => null,
		out: (text) => out.push(text),
		err: (text) => err.push(text),
		...options,
	});
	return { status, out: out.join(""), err: err.join("") };
}

const sorted = (changes) =>
	changes.files.map((f) => `${f.path}${f.deleted ? " (deleted)" : ""}`).sort();

describe("parseArgs", () => {
	it("defaults to origin/main and running the checks", () => {
		expect(parseArgs([])).toEqual({ base: "origin/main", list: false });
	});

	it("takes --base <ref> and --list", () => {
		expect(parseArgs(["--list", "--base", "main"])).toEqual({
			base: "main",
			list: true,
		});
	});

	it("refuses an unknown option or a --base without a ref", () => {
		expect(parseArgs(["--fast"]).error).toMatch(/unknown option: --fast/);
		expect(parseArgs(["--base"]).error).toMatch(/--base needs a ref/);
	});
});

describe("changedFiles", () => {
	it(
		"counts committed, uncommitted, untracked and deleted files against the merge base",
		() => {
			const dir = repoWith({ "a.md": "a\n", "b.md": "b\n", "c.md": "c\n" });
			put(dir, { "a.md": "a2\n" });
			commitAll(dir);
			put(dir, { "b.md": "b2\n", "new.md": "n\n" });
			rmSync(join(dir, "c.md"));
			const changes = changedFiles(fakeExec().exec, dir, "origin/main");
			expect(sorted(changes)).toEqual([
				"a.md",
				"b.md",
				"c.md (deleted)",
				"new.md",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"counts a rename as its deleted old path and its new path",
		() => {
			const dir = repoWith({ "docs/old.md": "same text\n" });
			git(dir, "mv", "docs/old.md", "docs/new.md");
			commitAll(dir);
			const changes = changedFiles(fakeExec().exec, dir, "origin/main");
			expect(sorted(changes)).toEqual(["docs/new.md", "docs/old.md (deleted)"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken when the base ref cannot be read",
		() => {
			const dir = repoWith({ "a.md": "a\n" });
			const changes = changedFiles(fakeExec().exec, dir, "no-such-ref");
			expect(changes.broken).toMatch(/no-such-ref/);
		},
		TEST_TIMEOUT,
	);
});

describe("selectTests", () => {
	const changed = (...paths) =>
		paths.map((path) => ({
			path: path.replace(/ \(deleted\)$/, ""),
			deleted: path.endsWith(" (deleted)"),
		}));
	const pick = (paths, tests, related = new Map()) =>
		selectTests({
			changed: changed(...paths),
			tests: new Map(Object.entries(tests)),
			related,
		});

	it("picks a changed test file", () => {
		expect(pick(["tests/a.test.mjs"], { "tests/a.test.mjs": "" })).toEqual([
			{ file: "tests/a.test.mjs", reasons: ["changed test file"] },
		]);
	});

	it("never picks a deleted test file, which cannot run", () => {
		expect(pick(["tests/a.test.mjs (deleted)"], {})).toEqual([]);
	});

	it("picks the tests vitest relates to a changed module", () => {
		const related = new Map([["src/m.ts", ["tests/m.test.ts"]]]);
		expect(pick(["src/m.ts"], { "tests/m.test.ts": "" }, related)).toEqual([
			{
				file: "tests/m.test.ts",
				reasons: ["imports src/m.ts (vitest related)"],
			},
		]);
	});

	it("picks a test that reads a changed root file, not one that only writes a file of that name", () => {
		const tests = {
			"tests/pin.test.mjs": 'const readme = read("README.md");\n',
			"tests/url.test.mjs":
				'readFileSync(new URL("../README.md", import.meta.url), "utf8");\n',
			"tests/fixture.test.mjs": 'put(repo, "README.md", "old\\n");\n',
		};
		expect(pick(["README.md"], tests)).toEqual([
			{ file: "tests/pin.test.mjs", reasons: ["reads README.md"] },
			{ file: "tests/url.test.mjs", reasons: ["reads README.md"] },
		]);
	});

	it("picks a test naming a changed file's repo-relative path, deleted ones included", () => {
		const tests = {
			"tests/a.test.mjs": 'read("skills/implement/SKILL.md")\n',
			"tests/b.test.mjs": 'const F = "skills/old/ref.md";\n',
			"tests/c.test.mjs": 'read("skills/other/SKILL.md")\n',
		};
		expect(
			pick(["skills/implement/SKILL.md", "skills/old/ref.md (deleted)"], tests),
		).toEqual([
			{
				file: "tests/a.test.mjs",
				reasons: ["names skills/implement/SKILL.md"],
			},
			{
				file: "tests/b.test.mjs",
				reasons: ["names skills/old/ref.md (deleted)"],
			},
		]);
	});

	it("matches a distinctive basename but never a generic one like SKILL.md", () => {
		const tests = {
			"tests/a.test.mjs":
				'join(ROOT, "skills", "_shared", "odin-commands.md")\n',
			"tests/b.test.mjs": 'join(ROOT, "skills", name, "SKILL.md")\n',
		};
		expect(
			pick(["skills/_shared/odin-commands.md", "skills/x/SKILL.md"], tests),
		).toEqual([
			{
				file: "tests/a.test.mjs",
				reasons: [
					"names odin-commands.md (basename of skills/_shared/odin-commands.md)",
				],
			},
		]);
	});

	it("does not match a path inside a longer name", () => {
		const tests = { "tests/a.test.mjs": 'read("docs/x/a.md.bak")\n' };
		expect(pick(["docs/x/a.md"], tests)).toEqual([]);
	});

	it("only reads the text of files outside tests/; a changed helper relies on vitest related", () => {
		const tests = { "tests/a.test.mjs": 'import "./helpers/h.mjs";\n' };
		expect(pick(["tests/helpers/h.mjs"], tests)).toEqual([]);
	});

	it("gives one line per reason when several apply", () => {
		const related = new Map([["scripts/x.mjs", ["tests/x.test.mjs"]]]);
		const tests = { "tests/x.test.mjs": 'import "../scripts/x.mjs";\n' };
		expect(pick(["scripts/x.mjs", "tests/x.test.mjs"], tests, related)).toEqual(
			[
				{
					file: "tests/x.test.mjs",
					reasons: [
						"changed test file",
						"imports scripts/x.mjs (vitest related)",
						"names scripts/x.mjs",
					],
				},
			],
		);
	});
});

describe("pickTempParent", () => {
	it("takes the first candidate with no node_modules in any folder above it", () => {
		const above = (dir) => (dir === "/home/u/tmp" ? "/home/u" : null);
		expect(pickTempParent(["/home/u/tmp", "/"], above)).toEqual({
			parent: "/",
		});
	});

	it("is broken when every candidate has node_modules above it", () => {
		const result = pickTempParent(["/a", "/b"], () => "/");
		expect(result.broken).toMatch(/node_modules/);
	});

	it("reads the real folders by default", () => {
		const parent = join(TMP, "with-modules");
		mkdirSync(join(parent, "node_modules"), { recursive: true });
		mkdirSync(join(parent, "inner"));
		expect(pickTempParent([join(parent, "inner")]).broken).toMatch(
			/node_modules/,
		);
	});
});

describe("checkPush", () => {
	const PIN = 'const readme = read("README.md");\n';

	it(
		"--list prints the plan and the picked tests, and runs no check",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { args: ["--list"], exec });
			expect(res.status).toBe(0);
			expect(calls).toEqual([]);
			expect(res.out).toContain("tests/pin.test.mjs: reads README.md");
			for (const step of ["lint", "typecheck", "deps", "knip"])
				expect(res.out).toContain(`pnpm ${step}`);
			expect(res.out).toContain("section-hashes");
			expect(res.out).toContain("smoke:copied");
		},
		TEST_TIMEOUT,
	);

	it(
		"runs the checks in order, then Vitest on the picked tests with two workers",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { exec });
			expect(res.status).toBe(0);
			const names = calls.map(line);
			expect(names[0]).toMatch(/^pnpm --version/);
			expect(names.slice(1, 5)).toEqual([
				"pnpm lint",
				"pnpm typecheck",
				"pnpm deps",
				"pnpm knip",
			]);
			expect(names[5]).toMatch(
				/section-hashes\.mjs --check .*section-hashes\.json$/,
			);
			expect(names[6]).toMatch(/smoke-copied-plugin\.mjs --in /);
			expect(names[7]).toMatch(
				/vitest\.mjs run --maxWorkers=2 tests\/pin\.test\.mjs$/,
			);
			expect(calls[7].options.cwd).toBe(dir);
			expect(res.out).toMatch(/check:push: passed/);
		},
		TEST_TIMEOUT,
	);

	it(
		"says plainly when no test is picked, and that is not a failure",
		async () => {
			const dir = repoWith({ "docs/a.md": "a\n", "tests/x.test.mjs": "" });
			put(dir, { "docs/a.md": "b\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { exec });
			expect(res.status).toBe(0);
			expect(res.out).toContain("no tests selected");
			expect(calls.some((call) => line(call).includes("vitest"))).toBe(false);
			expect(res.out).not.toMatch(/tests: passed/);
		},
		TEST_TIMEOUT,
	);

	it(
		"stops at the first failed check, names it and exits 1",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec, calls } = fakeExec((call) => ({
				status: line(call) === "pnpm typecheck" ? 1 : 0,
			}));
			const res = await run(dir, { exec });
			expect(res.status).toBe(1);
			expect(res.err).toMatch(/check:push: typecheck failed/);
			expect(calls.map(line)).not.toContain("pnpm deps");
		},
		TEST_TIMEOUT,
	);

	it(
		"prints the exact --write command when the section hashes are stale",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec } = fakeExec((call) => ({
				status: line(call).includes("section-hashes") ? 1 : 0,
			}));
			const res = await run(dir, { exec });
			expect(res.status).toBe(1);
			expect(res.err).toContain(REBASELINE);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken (exit 2) when the base ref cannot be read, before any check",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { args: ["--base", "nope"], exec });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/check:push: broken: .*nope/);
			expect(calls).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken (exit 2) when vitest related cannot run, never an empty selection",
		async () => {
			const dir = repoWith({ "src/m.mjs": "export {};\n" });
			put(dir, { "src/m.mjs": "export const a = 1;\n" });
			const res = await run(dir, {
				exec: fakeExec().exec,
				related: async () => {
					throw new Error("vite exploded");
				},
			});
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/broken: .*vite exploded/);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken (exit 2) when pnpm cannot run",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec, calls } = fakeExec(() => ({ status: 127 }));
			const res = await run(dir, { exec });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/broken: pnpm cannot run/);
			expect(calls).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken (exit 2) when no temp folder lacks node_modules above it, and runs no tests",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { exec, above: () => "C:/Users/u" });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/check:push: broken: .*node_modules/);
			expect(calls.some((call) => line(call).includes("smoke-copied"))).toBe(
				false,
			);
			expect(calls.some((call) => line(call).includes("vitest"))).toBe(false);
			expect(res.out).not.toMatch(/check:push: passed/);
		},
		TEST_TIMEOUT,
	);

	it(
		"copies into a fresh folder under the chosen parent and removes it afterwards",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { exec });
			expect(res.status).toBe(0);
			const smoke = calls.find((call) => line(call).includes("smoke-copied"));
			const into = smoke.args[smoke.args.indexOf("--in") + 1];
			expect(into.startsWith(join(TMP, "odin-check-push-"))).toBe(true);
			expect(existsSync(into)).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"treats a smoke exit 2 as broken, not as a failed check",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const { exec } = fakeExec((call) => ({
				status: line(call).includes("smoke-copied") ? 2 : 0,
			}));
			const res = await run(dir, { exec });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/check:push: broken: smoke:copied/);
		},
		TEST_TIMEOUT,
	);

	it(
		"refuses an unknown option as broken",
		async () => {
			const dir = repoWith({ "a.md": "a\n" });
			const res = await run(dir, { args: ["--nope"], exec: fakeExec().exec });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/unknown option: --nope/);
		},
		TEST_TIMEOUT,
	);
});
