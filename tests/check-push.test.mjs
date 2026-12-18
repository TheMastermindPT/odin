// tests/check-push.test.mjs — `pnpm check:push` (scripts/dev/check-push.mjs): the change
// against the merge base with origin/main, the test selection and what it leaves
// uncovered (what a test reaches is tests/test-graph.test.mjs), the fixed check order,
// the warnings for files a push would not send, and the broken cases (unreadable base,
// no usable temp folder). Git is real (temp repositories); pnpm, node and Vitest are
// faked through `exec`.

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
import { startProcess } from "../scripts/dev/budgeted-tests.mjs";
import {
	changedFiles,
	checkPush,
	parseArgs,
	pickTempParent,
} from "../scripts/dev/check-push.mjs";
import { REBASELINE } from "../scripts/dev/section-hashes.mjs";
import { selectTests } from "../scripts/dev/test-graph.mjs";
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

/** A checkPush run in `cwd`, collecting its output. Budgeted test files go through the
    same fake as the other commands unless `start` is given. */
async function run(cwd, options = {}) {
	const out = [];
	const err = [];
	const status = await checkPush({
		cwd,
		args: [],
		start: async (...call) => options.exec(...call),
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
		expect(parseArgs([])).toEqual({
			base: "origin/main",
			list: false,
			full: false,
		});
	});

	it("takes --base <ref>, --list and --full", () => {
		expect(parseArgs(["--list", "--base", "main", "--full"])).toEqual({
			base: "main",
			list: true,
			full: true,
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
			expect(changes.files.filter((f) => f.added).map((f) => f.path)).toEqual([
				"new.md",
			]);
			expect(changes.uncommitted).toEqual(["b.md", "c.md"]);
			expect(changes.untracked).toEqual(["new.md"]);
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
	const change = (path, kind) => ({
		path,
		added: kind === "added",
		deleted: kind === "deleted",
	});
	/** The selection for `changed` in a folder holding `files`. */
	const select = (changed, files) => {
		repoCount += 1;
		const dir = join(TMP, `s${repoCount}`);
		put(dir, files);
		return selectTests(changed, dir);
	};

	it("picks a changed test file, and counts a deleted one as uncovered", () => {
		const { picks, coverage } = select(
			[change("tests/a.test.mjs"), change("tests/b.test.mjs", "deleted")],
			{ "tests/a.test.mjs": "" },
		);
		expect(picks).toEqual([
			{ file: "tests/a.test.mjs", reasons: ["changed test file"] },
		]);
		expect(coverage).toEqual([
			{ path: "tests/a.test.mjs", tests: 1, scans: 0 },
			{ path: "tests/b.test.mjs", tests: 0, scans: 0 },
		]);
	});

	it("gives one reason per changed file a test reaches", () => {
		const { picks } = select([change("src/a.mjs"), change("src/b.mjs")], {
			"tests/x.test.mjs": 'import "../src/a.mjs";\nimport "../src/b.mjs";\n',
			"tests/y.test.mjs": 'import "../src/b.mjs";\n',
		});
		expect(picks).toEqual([
			{
				file: "tests/x.test.mjs",
				reasons: [
					"reaches src/a.mjs (from tests/x.test.mjs)",
					"reaches src/b.mjs (from tests/x.test.mjs)",
				],
			},
			{
				file: "tests/y.test.mjs",
				reasons: ["reaches src/b.mjs (from tests/y.test.mjs)"],
			},
		]);
	});

	it("puts the changed tests first, then those that import a changed file directly, then the rest", () => {
		const { picks } = select(
			[change("src/a.mjs"), change("tests/z.test.mjs")],
			{
				"src/a.mjs": "export {};\n",
				"src/b.mjs": 'import "./a.mjs";\n',
				"tests/a.test.mjs": 'import "../src/b.mjs";\n',
				"tests/b.test.mjs": 'execFileSync("git", ["ls-files"]);\n',
				"tests/c.test.mjs": 'import "../src/b.mjs";\nimport "../src/a.mjs";\n',
				"tests/d.test.mjs": 'import "../src/a.mjs";\n',
				"tests/z.test.mjs": "",
			},
		);
		expect(picks.map((pick) => pick.file)).toEqual([
			"tests/z.test.mjs",
			"tests/c.test.mjs",
			"tests/d.test.mjs",
			"tests/a.test.mjs",
			"tests/b.test.mjs",
		]);
	});

	it("puts a test that names the changed command beside the direct imports, before one that only reaches it", () => {
		const viaCli = (args) =>
			`const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));\nspawnSync(ODIN, ${args});\n`;
		const { picks } = select([change("src/alpha.ts")], {
			"bin/odin": 'await import("../src/cli.ts");\n',
			"src/cli.ts": 'import { a } from "./alpha.ts";\n',
			"src/alpha.ts": 'export const a = { name: "alpha" };\n',
			"tests/helpers/alpha.mjs": 'export const ARGS = ["alpha"];\n',
			"tests/a-help.test.mjs": viaCli('["--help"]'),
			"tests/b-helper.test.mjs": `import { ARGS } from "./helpers/alpha.mjs";\n${viaCli("ARGS")}`,
			"tests/c-names.test.mjs": viaCli('["alpha"]'),
			"tests/d-direct.test.mjs": 'import "../src/alpha.ts";\n',
		});
		expect(picks.map((pick) => pick.file)).toEqual([
			"tests/c-names.test.mjs",
			"tests/d-direct.test.mjs",
			"tests/a-help.test.mjs",
			"tests/b-helper.test.mjs",
		]);
	});

	it("counts the tests that only scan the whole repository apart", () => {
		const { coverage } = select([change("LICENSE"), change("src/a.mjs")], {
			"tests/scan.test.mjs": 'execFileSync("git", ["ls-files"]);\n',
			"tests/a.test.mjs": 'import "../src/a.mjs";\n',
		});
		expect(coverage).toEqual([
			{ path: "LICENSE", tests: 0, scans: 1 },
			{ path: "src/a.mjs", tests: 1, scans: 1 },
		]);
	});
});

describe("pickTempParent", () => {
	it("takes the first candidate with no node_modules in any folder above it", () => {
		const above = (dir) => (dir === TMP ? "/up" : null);
		expect(pickTempParent([TMP, "/"], above)).toEqual({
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
	const PIN = 'const readme = readFileSync("README.md");\n';

	it(
		"counts the picked tests per changed file and names each file no test covers",
		async () => {
			const dir = repoWith({
				"README.md": "r\n",
				"docs/a.md": "a\n",
				"tests/pin.test.mjs": PIN,
			});
			put(dir, { "README.md": "r2\n", "docs/a.md": "b\n" });
			commitAll(dir);
			const res = await run(dir, { exec: fakeExec().exec });
			expect(res.status).toBe(0);
			expect(res.out).toContain("README.md: 1 test file(s)");
			expect(res.out).toContain("check:push: no test covers docs/a.md\n");
			expect(res.out).toMatch(
				/check:push: passed in \S+; no test covers 1 changed file\(s\)\n$/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"says when only whole-repository scans cover a changed file",
		async () => {
			const dir = repoWith({
				LICENSE: "a\n",
				"tests/scan.test.mjs": 'execFileSync("git", ["ls-files"]);\n',
			});
			put(dir, { LICENSE: "b\n" });
			const res = await run(dir, { args: ["--list"], exec: fakeExec().exec });
			expect(res.out).toContain(
				"check:push: only whole-repository scans cover LICENSE\n",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"says the push is not proven when files are uncommitted or untracked",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n", "new.mjs": "\n" });
			const res = await run(dir, { exec: fakeExec().exec });
			expect(res.status).toBe(0);
			expect(res.err).toMatch(
				/warning: 1 uncommitted and 1 untracked file\(s\).*a push sends only the commits/,
			);
			expect(res.err).toMatch(
				/warning: smoke:copied copies tracked files only.*new\.mjs/,
			);
			expect(res.out).not.toMatch(/check:push: passed/);
			expect(res.out).toMatch(
				/check:push: the working tree passed in .*; the commits were not checked on their own: commit, then run it again\n$/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"gives no warning for a committed tree",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n" });
			commitAll(dir);
			const res = await run(dir, { exec: fakeExec().exec });
			expect(res.err).toBe("");
			expect(res.out).toMatch(/check:push: passed in \S+\n$/);
		},
		TEST_TIMEOUT,
	);

	it(
		"--list prints the plan and the picked tests, and runs no check",
		async () => {
			const dir = repoWith({ "README.md": "r\n", "tests/pin.test.mjs": PIN });
			put(dir, { "README.md": "r2\n" });
			const { exec, calls } = fakeExec();
			const res = await run(dir, { args: ["--list"], exec });
			expect(res.status).toBe(0);
			expect(calls).toEqual([]);
			expect(res.out).toContain("tests/pin.test.mjs: reaches README.md");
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
			commitAll(dir);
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
				/vitest\.mjs run --maxWorkers=1 tests\/pin\.test\.mjs$/,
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
			expect(res.out).toContain("check:push: no test covers docs/a.md\n");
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
		"is broken (exit 2) when the tests cannot be traced, never an empty selection",
		async () => {
			const dir = repoWith({ "src/m.mjs": "export {};\n" });
			put(dir, { "src/m.mjs": "export const a = 1;\n" });
			const res = await run(dir, {
				exec: fakeExec().exec,
				select: async () => {
					throw new Error("no parser");
				},
			});
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/broken: .*no parser/);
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
			const res = await run(dir, { exec, above: () => "/up" });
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

describe("the time budget of the test step", () => {
	const MINUTE = 60_000;
	const FILES = ["a", "b", "c", "d", "e"].map((x) => `tests/${x}.test.mjs`);
	const ALL_PASS = () => ({ status: 0 });

	/** A committed change that picks FILES, in that order. */
	const changed = () => {
		const dir = repoWith({ "a.md": "a\n" });
		put(dir, { "a.md": "b\n" });
		commitAll(dir);
		return dir;
	};

	/** A run of `dir` in which each test file takes `minutes[file]` (default 2) on a fake
	    clock and ends as `answer(file)`. `started` holds `[file, minute]` in order, and
	    `most` is the most files that ran at once. */
	async function timed(dir, { minutes = {}, answer = ALL_PASS, args = [] }) {
		const { exec, calls } = fakeExec();
		const running = [];
		const seen = { started: [], most: 0 };
		let clock = 0;
		/** Ends the running file that is due first. */
		const endNext = () => {
			running.sort((a, b) => a.due - b.due);
			const next = running.shift();
			clock = Math.max(clock, next.due);
			next.resolve(answer(next.file));
		};
		const start = (_command, argv) =>
			new Promise((resolve) => {
				const file = argv.at(-1);
				seen.started.push([file, clock / MINUTE]);
				running.push({
					file,
					due: clock + (minutes[file] ?? 2) * MINUTE,
					resolve,
				});
				seen.most = Math.max(seen.most, running.length);
				setImmediate(endNext);
			});
		const res = await run(dir, {
			args,
			exec,
			start,
			now: () => clock,
			select: async (changes) => ({
				picks: FILES.map((file) => ({ file, reasons: ["r"] })),
				coverage: changes.map(({ path }) => ({ path, tests: 5, scans: 0 })),
			}),
		});
		return { ...res, ...seen, calls };
	}

	const lastLine = (out) => out.trimEnd().split("\n").at(-1);

	it(
		"runs two files at a time in the picked order, starts none after 5 minutes, and lets a running one finish",
		async () => {
			const res = await timed(changed(), {
				minutes: { [FILES[0]]: 4, [FILES[1]]: 5, [FILES[2]]: 9 },
			});
			expect(res.started).toEqual([
				[FILES[0], 0],
				[FILES[1], 0],
				[FILES[2], 4],
			]);
			expect(res.most).toBe(2);
			expect(res.out).toContain(`${FILES[2]}: passed`);
		},
		TEST_TIMEOUT,
	);

	it(
		"names each file not run and ends by saying the push is only PARTLY checked",
		async () => {
			const res = await timed(changed(), {
				minutes: { [FILES[0]]: 5, [FILES[1]]: 5 },
			});
			expect(res.status).toBe(0);
			for (const file of FILES.slice(2))
				expect(res.out).toContain(`check:push: not run: ${file}\n`);
			expect(res.out).not.toContain(`not run: ${FILES[0]}`);
			expect(lastLine(res.out)).toMatch(
				/^check:push: the push is only PARTLY checked \(\S+\): 3 of 5 test file\(s\) not run; CI runs the rest$/,
			);
			expect(res.out).not.toMatch(/check:push: (tests: )?passed/);
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps the uncommitted and uncovered notes on the PARTLY line",
		async () => {
			const dir = changed();
			put(dir, { "a.md": "c\n" });
			const res = await timed(dir, {
				minutes: { [FILES[0]]: 5, [FILES[1]]: 5 },
			});
			expect(lastLine(res.out)).toMatch(
				/PARTLY checked.*CI runs the rest; the commits were not checked on their own: commit, then run it again$/,
			);
			expect(res.out).not.toContain("the working tree passed");
		},
		TEST_TIMEOUT,
	);

	it(
		"reports a full pass when every file ran, even past the budget",
		async () => {
			const res = await timed(changed(), { minutes: { [FILES[4]]: 9 } });
			expect(res.status).toBe(0);
			expect(res.started).toHaveLength(5);
			expect(lastLine(res.out)).toMatch(/^check:push: passed in \S+$/);
			expect(res.out).not.toContain("PARTLY");
		},
		TEST_TIMEOUT,
	);

	it(
		"exits 1 on a failed file, shows its output, and still names the files not run",
		async () => {
			const res = await timed(changed(), {
				minutes: { [FILES[0]]: 5, [FILES[1]]: 5 },
				answer: (file) =>
					file === FILES[1]
						? { status: 1, output: "expected 1 to be 2\n" }
						: { status: 0, output: "noise\n" },
			});
			expect(res.status).toBe(1);
			expect(res.err).toContain("expected 1 to be 2");
			expect(res.err).toContain(`${FILES[1]}: failed`);
			expect(res.err).toMatch(/check:push: tests failed/);
			expect(res.out).toContain(`not run: ${FILES[2]}`);
			expect(res.out).not.toContain("noise");
			expect(res.out).not.toMatch(/PARTLY|check:push: passed/);
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken (exit 2) when Vitest cannot start or is killed, but a failed file still exits 1",
		async () => {
			const answers = {
				[FILES[0]]: { status: null, signal: "SIGKILL" },
				[FILES[1]]: { status: null, error: new Error("no node") },
			};
			const broken = await timed(changed(), {
				answer: (file) => answers[file] ?? { status: 0 },
			});
			expect(broken.status).toBe(2);
			expect(broken.err).toMatch(/broken: tests: .*a\.test\.mjs.*SIGKILL/);
			expect(broken.err).toContain("no node");
			const both = await timed(changed(), {
				answer: (file) => answers[file] ?? { status: 1 },
			});
			expect(both.status).toBe(1);
			expect(both.err).toContain("SIGKILL");
		},
		TEST_TIMEOUT,
	);

	it(
		"--full runs every file in one Vitest run with no budget",
		async () => {
			const res = await timed(changed(), { args: ["--full"] });
			expect(res.status).toBe(0);
			expect(res.started).toEqual([]);
			expect(line(res.calls.at(-1))).toMatch(
				new RegExp(`vitest\\.mjs run --maxWorkers=2 ${FILES.join(" ")}$`),
			);
			expect(lastLine(res.out)).toMatch(/^check:push: passed in \S+$/);
		},
		TEST_TIMEOUT,
	);
});

describe("startProcess", () => {
	it("resolves to the exit status and the joined output", async () => {
		const res = await startProcess(
			process.execPath,
			["-e", 'console.log("out"); console.error("err"); process.exitCode = 3;'],
			{},
		);
		expect(res.status).toBe(3);
		expect(res.output).toContain("out");
		expect(res.output).toContain("err");
	});

	it("resolves to the error of a command that cannot start", async () => {
		const res = await startProcess(join(TMP, "no-such-command"), [], {});
		expect(res.error.message).toMatch(/ENOENT/);
	});
});
