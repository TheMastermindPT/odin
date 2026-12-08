// tests/check-linux.test.mjs — `pnpm check:linux` (scripts/dev/check-linux.mjs): the /mnt
// path of the checkout, a clear refusal when WSL is absent or the tree is dirty, and the
// script WSL runs. WSL itself is faked: `exec` stands in for spawnSync.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	checkLinux,
	checkoutState,
	linuxScript,
	toWslPath,
	wslProblem,
} from "../scripts/dev/check-linux.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "dev", "check-linux.mjs");
const TMP = mkdtempSync(join(tmpdir(), "odin-check-linux-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
const TEST_TIMEOUT = scaled(60_000);

/** A spawnSync stand-in: real git, and a fake wsl.exe answering `wslList` to
    `wsl -l -q` and `wslRun` to the run itself. Records each wsl call. */
function fakeExec({ wslList = { status: 0 }, wslRun = { status: 0 } } = {}) {
	const calls = [];
	const exec = (command, args, options) => {
		if (command !== "wsl.exe") return spawnSync(command, args, options);
		calls.push({ args, options });
		return args[0] === "-l" ? wslList : wslRun;
	};
	return { exec, calls };
}

/** A checkLinux run, collecting its output. */
function run(options) {
	const out = [];
	const err = [];
	const status = checkLinux({
		platform: "win32",
		out: (text) => out.push(text),
		err: (text) => err.push(text),
		...options,
	});
	return { status, out: out.join(""), err: err.join("") };
}

describe("toWslPath", () => {
	it("maps a drive-letter path to /mnt/<drive>, lower-casing the drive", () => {
		expect(toWslPath("C:\\work\\GitHub\\odin")).toBe("/mnt/c/work/GitHub/odin");
		expect(toWslPath("D:/work/My Repo/")).toBe("/mnt/d/work/My Repo");
		expect(toWslPath("e:\\a\\\\b")).toBe("/mnt/e/a/b");
		expect(toWslPath("C:\\")).toBe("/mnt/c");
	});

	it("throws for paths with no /mnt form", () => {
		for (const path of ["relative\\dir", "\\\\server\\share\\x", "/home/x"]) {
			expect(() => toWslPath(path)).toThrow(
				`not an absolute drive-letter Windows path: ${path}`,
			);
		}
	});
});

describe("wslProblem", () => {
	it("says WSL is not found when wsl.exe cannot be found", () => {
		expect(wslProblem({ error: { code: "ENOENT" } })).toBe(
			"WSL not found: wsl.exe is not on PATH (install WSL with `wsl --install`)",
		);
	});

	it("names a failing `wsl -l`, decoding its UTF-16 output", () => {
		const stdout = Buffer.from(
			"Windows Subsystem for Linux has no installed distributions.\r\n",
			"utf16le",
		);
		expect(wslProblem({ status: 1, stdout, stderr: Buffer.alloc(0) })).toBe(
			"WSL not usable: `wsl -l` failed (exit 1): Windows Subsystem for Linux has no installed distributions.",
		);
	});

	it("is null when `wsl -l` succeeds", () => {
		expect(wslProblem({ status: 0 })).toBeNull();
	});
});

describe("checkLinux", () => {
	const clean = initRepo(join(TMP, "clean"));
	const dirty = initRepo(join(TMP, "dirty"));
	writeFileSync(join(dirty, "f.txt"), "changed");
	writeFileSync(join(dirty, "new.txt"), "untracked");

	it("refuses off Windows", () => {
		const { exec, calls } = fakeExec();
		const res = run({ args: [], platform: "linux", cwd: clean, exec });
		expect(res.status).toBe(2);
		expect(res.err).toBe(
			"check:linux: runs from Windows through WSL; this is linux, so run `pnpm check` directly\n",
		);
		expect(calls).toEqual([]);
	});

	it("refuses when wsl.exe is absent or `wsl -l` fails, before any run", () => {
		for (const wslList of [
			{ error: { code: "ENOENT" } },
			{ status: 4294967295, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
		]) {
			const { exec, calls } = fakeExec({ wslList });
			const res = run({ args: [], cwd: clean, exec });
			expect(res.status).toBe(2);
			expect(res.err).toMatch(/^check:linux: WSL not (found|usable): /);
			expect(calls.map((call) => call.args)).toEqual([["-l", "-q"]]);
		}
	});

	it("refuses an unknown option", () => {
		const res = run({ args: ["--dirty"], cwd: clean, exec: fakeExec().exec });
		expect(res.status).toBe(2);
		expect(res.err).toBe(
			"check:linux: unknown option: --dirty (only --allow-dirty)\n",
		);
	});

	// The next three drive the Windows flow on a real throwaway repository, whose folder
	// must be a Windows path for the /mnt/<drive> conversion; check:linux itself only
	// runs on Windows, so on other systems they are skipped, not faked.
	it.runIf(process.platform === "win32")(
		"refuses a dirty checkout, and only warns with --allow-dirty",
		() => {
			const refused = fakeExec();
			const res = run({ args: [], cwd: dirty, exec: refused.exec });
			expect(res.status).toBe(2);
			expect(res.err).toBe(
				"check:linux: commit first: the Linux run uses the committed tree (2 uncommitted change(s) here); or pass --allow-dirty to run anyway\n",
			);
			expect(refused.calls).toHaveLength(1);

			const allowed = fakeExec({ wslRun: { status: 0 } });
			const warned = run({
				args: ["--allow-dirty"],
				cwd: dirty,
				exec: allowed.exec,
			});
			expect(warned.status).toBe(0);
			expect(warned.err).toContain(
				"check:linux: warning: commit first: the Linux run uses the committed tree",
			);
			expect(allowed.calls).toHaveLength(2);
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"runs the script through `wsl --exec bash -s` and passes its exit code",
		() => {
			const { exec, calls } = fakeExec({ wslRun: { status: 7 } });
			const res = run({ args: [], cwd: clean, exec });
			expect(res.status).toBe(7);
			expect(res.err).toBe("");
			const [, linux] = calls;
			expect(linux.args).toEqual(["--exec", "bash", "-s"]);
			expect(linux.options.stdio).toEqual(["pipe", "inherit", "inherit"]);
			const sha = git(clean, "rev-parse", "HEAD");
			// The /mnt path names the long form even when TEMP is an 8.3 short path.
			const source = toWslPath(realPath(clean));
			expect(linux.options.input).toBe(
				linuxScript({ source, ref: "main", sha }),
			);
			expect(res.out).toBe(`check:linux: main (${sha}) from ${source}\n`);
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"fetches the HEAD commit when the checkout is detached",
		() => {
			const detached = initRepo(join(TMP, "detached"));
			git(detached, "checkout", "-q", "--detach");
			const sha = git(detached, "rev-parse", "HEAD");
			const { exec, calls } = fakeExec();
			expect(run({ args: [], cwd: detached, exec }).status).toBe(0);
			expect(calls[1].options.input).toContain(`git fetch '/mnt/`);
			expect(calls[1].options.input).toContain(`' '${sha}'\n`);
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"refuses a linked worktree after the WSL probe, naming the main checkout, and never runs",
		() => {
			const main = initRepo(join(TMP, "wt-main"));
			const linked = join(TMP, "wt-linked");
			git(main, "worktree", "add", "-q", "-b", "side", linked);
			const { exec, calls } = fakeExec();
			const res = run({ args: [], cwd: linked, exec });
			expect(res.status).toBe(2);
			const match =
				/^check:linux: broken: this is a linked worktree; run it from the main checkout \((.+)\)\n$/.exec(
					res.err,
				);
			expect(match, res.err).not.toBeNull();
			expect(realPath(match?.[1] ?? "").toLowerCase()).toBe(
				realPath(main).toLowerCase(),
			);
			expect(calls.map((call) => call.args)).toEqual([["-l", "-q"]]);
			expect(res.out).toBe("");
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"runs from a subfolder of the main checkout, where git names its folder absolutely",
		() => {
			const main = initRepo(join(TMP, "sub-main"));
			mkdirSync(join(main, "sub"));
			const { exec, calls } = fakeExec();
			expect(run({ args: [], cwd: join(main, "sub"), exec }).err).toBe("");
			expect(calls.map((call) => call.args[0])).toEqual(["-l", "--exec"]);
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"as a command, says WSL is not found when wsl.exe is not on PATH",
		() => {
			const bin = dirname(process.execPath);
			const res = spawnSync(process.execPath, [SCRIPT], {
				encoding: "utf-8",
				env: { PATH: bin, Path: bin, SystemRoot: process.env.SystemRoot },
			});
			expect(res.status).toBe(2);
			expect(res.stderr).toBe(
				"check:linux: WSL not found: wsl.exe is not on PATH (install WSL with `wsl --install`)\n",
			);
		},
		TEST_TIMEOUT,
	);
});

describe("checkoutState worktree check", () => {
	const cwd = "C:\\work\\odin";
	/** A git stand-in answering --git-dir and --git-common-dir as given, and every
	    other read with a clean `main` checkout. */
	const gitExec =
		({ gitDir, commonDir, worktrees = { status: 1, stdout: "" } }) =>
		(_command, args) => {
			const answer = (stdout) => ({ status: 0, stdout: `${stdout}\n` });
			if (args.includes("--git-dir")) return answer(gitDir);
			if (args.includes("--git-common-dir")) return answer(commonDir);
			if (args[0] === "worktree") return worktrees;
			if (args.includes("--abbrev-ref")) return answer("main");
			if (args[0] === "status") return answer("");
			return answer("a".repeat(40));
		};
	const clean = { dirty: 0, sha: "a".repeat(40), ref: "main" };

	it("a relative and an absolute name for the same folder are no mismatch", () => {
		const exec = gitExec({ gitDir: ".git", commonDir: `${cwd}\\.git` });
		expect(checkoutState(exec, cwd, "win32")).toEqual(clean);
	});

	it("a drive-letter case difference is no mismatch on Windows", () => {
		const exec = gitExec({
			gitDir: "c:/work/odin/.git",
			commonDir: "C:\\work\\odin\\.git",
		});
		expect(checkoutState(exec, cwd, "win32")).toEqual(clean);
	});

	it("a case difference is a mismatch off Windows", () => {
		const exec = gitExec({ gitDir: "/w/A/.git", commonDir: "/w/a/.git" });
		expect(checkoutState(exec, "/w/a", "linux")).toEqual({
			broken: "this is a linked worktree; run it from the main checkout",
		});
	});

	it("a linked worktree is broken, naming the first worktree as the main checkout", () => {
		const exec = gitExec({
			gitDir: "C:/work/main/.git/worktrees/odin",
			commonDir: "C:/work/main/.git",
			worktrees: {
				status: 0,
				stdout:
					"worktree C:/work/main\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/work/odin\n",
			},
		});
		expect(checkoutState(exec, cwd, "win32")).toEqual({
			broken:
				"this is a linked worktree; run it from the main checkout (C:/work/main)",
		});
	});

	it("Q42: a malformed worktree stanza is its one-line exit-2 error, never a stack trace", () => {
		const exec = gitExec({
			gitDir: "C:/work/main/.git/worktrees/odin",
			commonDir: "C:/work/main/.git",
			worktrees: { status: 0, stdout: "HEAD abc\nbranch refs/heads/main\n\n" },
		});
		const wsl = (command, args, options) =>
			command === "wsl.exe" ? { status: 0 } : exec(command, args, options);
		const res = run({ args: [], cwd, exec: wsl });
		expect(res.status).toBe(2);
		expect(res.err).toMatch(
			/^check:linux: broken: git worktree list cannot be read: [^\n]+\n$/,
		);
		expect(res.out).toBe("");
	});

	it("leaves out the main checkout when git cannot list the worktrees", () => {
		const exec = gitExec({
			gitDir: "C:/work/main/.git/worktrees/odin",
			commonDir: "C:/work/main/.git",
		});
		expect(checkoutState(exec, cwd, "win32")).toEqual({
			broken: "this is a linked worktree; run it from the main checkout",
		});
	});
});

describe("linuxScript", () => {
	const script = linuxScript({
		source: "/mnt/c/it's here",
		ref: "feat/x",
		sha: "a".repeat(40),
	});
	const order = (...parts) => parts.map((part) => script.indexOf(part));

	it("sources nvm, then fetches, checks out, installs and checks, in order", () => {
		const at = order(
			'. "$HOME/.nvm/nvm.sh"',
			"set -euo pipefail",
			`git fetch '/mnt/c/it'\\''s here' 'feat/x'`,
			"git checkout --force FETCH_HEAD",
			`!= '${"a".repeat(40)}'`,
			"pnpm install --frozen-lockfile",
			"pnpm check",
		);
		expect(at.every((index) => index >= 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
	});

	it("runs pnpm check with ODIN_REQUIRE_AST_GREP=1 and ODIN_REQUIRE_BASH=1, so a missing ast-grep or bash fails the real-tool tests", () => {
		expect(script).toContain(
			"ODIN_REQUIRE_AST_GREP=1 ODIN_REQUIRE_BASH=1 pnpm check",
		);
	});

	it("clones ~/odin-linux only when missing, and refuses a non-clone there", () => {
		expect(script).toContain('local clone="$HOME/odin-linux"');
		expect(script).toContain(
			`if [ ! -d "$clone/.git" ]; then\n\t\techo "check:linux: cloning this checkout into $clone"\n\t\tgit clone '/mnt/c/it'\\''s here' "$clone"`,
		);
		expect(script).toContain("exists but is not a git clone");
	});

	it("is read whole before it runs, so no command eats the rest from stdin", () => {
		expect(script.startsWith("main() {\n")).toBe(true);
		expect(script.endsWith("}\nmain </dev/null\n")).toBe(true);
	});

	it("resets a clone it made with checkout --force and git clean -fd, never -x", () => {
		expect(script).toContain('.git/odin-check-linux"');
		const at = order("git checkout --force FETCH_HEAD", "git clean -fd\n");
		expect(at.every((index) => index >= 0)).toBe(true);
		expect(script).not.toMatch(/git clean -[a-z]*x/);
	});
});

/** A bash for the generated script: Git's own on Windows (never WSL's bash.exe, which
    would run another system), `bash` elsewhere; null when there is none. */
const bashPath = () => {
	if (process.platform !== "win32") return "bash";
	const exec = spawnSync("git", ["--exec-path"], { encoding: "utf-8" });
	const bash = join(exec.stdout.trim(), "..", "..", "..", "bin", "bash.exe");
	return exec.status === 0 && existsSync(bash) ? bash : null;
};
const BASH = bashPath();

describe.runIf(BASH)("linuxScript run by a real bash on a real clone", () => {
	/** A fresh HOME whose ~/.nvm/nvm.sh stands in node and pnpm, and a source repository. */
	const setup = () => {
		const home = mkdtempSync(join(TMP, "home-"));
		mkdirSync(join(home, ".nvm"));
		writeFileSync(
			join(home, ".nvm", "nvm.sh"),
			'node() { echo v0; }\npnpm() { echo "pnpm $*"; }\n',
		);
		const source = initRepo(mkdtempSync(join(TMP, "source-"))).replaceAll(
			"\\",
			"/",
		);
		const clone = join(home, "odin-linux");
		return { home, source, clone, sha: git(source, "rev-parse", "HEAD") };
	};

	const runScript = ({ home, source, sha }) =>
		spawnSync(BASH, ["-s"], {
			input: linuxScript({ source, ref: "main", sha }),
			encoding: "utf-8",
			env: { ...process.env, HOME: home },
		});

	const cloned = (s) => {
		git(TMP, "clone", "-q", s.source, s.clone);
		return s.clone;
	};
	const marker = (clone) => join(clone, ".git", "odin-check-linux");

	it(
		"no clone yet: clones, marks it as check:linux's own, and runs",
		() => {
			const s = setup();
			const res = runScript(s);
			expect(res.status, res.stderr).toBe(0);
			expect(existsSync(marker(s.clone))).toBe(true);
			expect(res.stdout).toContain("pnpm check");
		},
		TEST_TIMEOUT,
	);

	it(
		"an unmarked clone with tracked and untracked changes is broken and left untouched",
		() => {
			const s = setup();
			const clone = cloned(s);
			writeFileSync(join(clone, "f.txt"), "mine");
			writeFileSync(join(clone, "notes.txt"), "mine too");
			const res = runScript(s);
			expect(res.status).toBe(2);
			expect(res.stderr).toMatch(
				/^check:linux: broken: \S*odin-linux has local changes \(2 files\) and was not created by check:linux; commit, stash or remove it\n$/,
			);
			expect(readFileSync(join(clone, "f.txt"), "utf-8")).toBe("mine");
			expect(existsSync(join(clone, "notes.txt"))).toBe(true);
			expect(existsSync(marker(clone))).toBe(false);
			expect(res.stdout).not.toContain("pnpm");
		},
		TEST_TIMEOUT,
	);

	it(
		"a marked clone with changes is reset: tracked restored, untracked removed, ignored kept",
		() => {
			const s = setup();
			const clone = cloned(s);
			writeFileSync(marker(clone), "");
			writeFileSync(join(clone, ".git", "info", "exclude"), "kept.log\n");
			writeFileSync(join(clone, "f.txt"), "stale");
			writeFileSync(join(clone, "leftover.test.mjs"), "stale");
			writeFileSync(join(clone, "kept.log"), "ignored");
			const res = runScript(s);
			expect(res.status, res.stderr).toBe(0);
			expect(readFileSync(join(clone, "f.txt"), "utf-8")).toBe("x");
			expect(existsSync(join(clone, "leftover.test.mjs"))).toBe(false);
			expect(existsSync(join(clone, "kept.log"))).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"a clean unmarked clone is used and marked",
		() => {
			const s = setup();
			const clone = cloned(s);
			const res = runScript(s);
			expect(res.status, res.stderr).toBe(0);
			expect(existsSync(marker(clone))).toBe(true);
			expect(res.stdout).toContain("pnpm check");
		},
		TEST_TIMEOUT,
	);
});
