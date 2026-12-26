// tests/approve-outward-sure-cd.test.mjs: a directory change that cannot fail leaves
// no other folder for the commit after it (hooks/_sure-folder-change.mjs), so
// `cd <worktree>; git commit` is judged in the worktree only; one that may fail still
// asks for the folder the session stands in. Seam: the outward-action hook, in a main
// checkout on the unapproved `main` with linked worktrees.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { decideHere, eventsIn, OUTWARD } from "./helpers/outward-hook.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const WINDOWS = process.platform === "win32";

const root = mkdtempSync(join(tmpdir(), "odin-sure-cd-")).replaceAll("\\", "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A linked worktree of `repo` at `path`, using odin, on a new approved branch. */
function approvedWorktree(repo, path, branch) {
	git(repo, "worktree", "add", "-q", "-b", branch, path);
	git(repo, "config", `branch.${branch}.odinApproved`, "true");
	mkdirSync(`${path}/.odin`);
	mkdirSync(`${path}/sub`);
	return path;
}

const main = initRepo(`${root}/main`, { odin: true });
const wt = approvedWorktree(main, `${root}/wt`, "feat/a");
const spaced = approvedWorktree(main, `${root}/w t`, "feat/b");
// The other way round: the session's checkout is approved, the worktree is on main.
const work = initRepo(`${root}/work`, { odin: true });
git(work, "switch", "-q", "-c", "feat/c");
git(work, "config", "branch.feat/c.odinApproved", "true");
const onMain = `${root}/on-main`;
git(work, "worktree", "add", "-q", onMain, "main");
mkdirSync(`${onMain}/.odin`);
writeFileSync(`${root}/file`, "x");
symlinkSync(wt, `${root}/link`, "junction");
symlinkSync(`${root}/gone`, `${root}/dead-link`, "junction");

const { bashEvent, expectAsks, expectSilent, in_, psIn } = eventsIn({
	ok: main,
});
const ASK = "[odin-hook] ";
const GATE = "[odin-hook] commit off an approved branch:";
const COMMIT = 'git add -A; git commit -m "x"';
const backslashed = (path) => path.replaceAll("/", "\\");
const gitBash = (path) =>
	path.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);

describe("a directory change that cannot fail", () => {
	it(
		"is silent for a commit in an approved worktree, in every spelling",
		() => {
			expectSilent([
				`cd ${wt}; ${COMMIT}`,
				`cd ${wt}\n${COMMIT}`,
				`cd "${wt}"; ${COMMIT}`,
				`cd '${spaced}'; ${COMMIT}`,
				`cd -- ${wt}; ${COMMIT}`,
				`cd ${wt} 2>/dev/null; ${COMMIT}`,
				`cd ${wt} || exit 1; ${COMMIT}`,
				`cd ${wt} && git add -A; git commit -m x`,
				`pushd ${wt}; ${COMMIT}`,
				`cd ../wt; ${COMMIT}`,
				`cd ..; cd wt; ${COMMIT}`,
				`cd .. && cd wt; ${COMMIT}`,
				`cd ${root}/link; ${COMMIT}`,
				...(WINDOWS
					? [
							`cd ${gitBash(wt)}; ${COMMIT}`,
							`cd "${backslashed(wt)}"; ${COMMIT}`,
							`cd '${backslashed(spaced)}'; ${COMMIT}`,
						]
					: []),
			]);
		},
		TIMEOUT,
	);

	it(
		"is silent in PowerShell too",
		() => {
			expectSilent(
				[
					`Set-Location ${wt}; ${COMMIT}`,
					`Set-Location -LiteralPath '${spaced}'; ${COMMIT}`,
					`cd "${spaced}"; ${COMMIT}`,
					`$ErrorActionPreference = 'Stop'; sl ${wt}; ${COMMIT}`,
					`Write-Output start; cd ../wt; ${COMMIT}`,
					...(WINDOWS ? [`cd ${backslashed(wt)}; ${COMMIT}`] : []),
				],
				psIn(main),
			);
		},
		TIMEOUT,
	);

	it(
		"is silent after commands that touch no folder",
		() => {
			expectSilent([
				`set -e; cd ${wt}; ${COMMIT}`,
				`set -euo pipefail\ncd ${wt}\n${COMMIT}`,
				`A=1 B=2; export C=3; cd ${wt}; ${COMMIT}`,
				`export C=3 && cd ${wt}; ${COMMIT}`,
				`echo start; pwd; ls | head -3; cd ${wt}; ${COMMIT}`,
				`cd ${wt}; ${"git add -A; ".repeat(3000)}git commit -m x`,
			]);
		},
		TIMEOUT,
	);
});

describe("a directory change that may fail", () => {
	it(
		"asks when the target is no folder the shell can enter",
		() => {
			expectAsks(
				[
					`cd ${root}/gone; ${COMMIT}`,
					`cd ${root}/file; ${COMMIT}`,
					`cd ${root}/dead-link; ${COMMIT}`,
					`cd ${root}/gone; cd ${wt}; ${COMMIT}`,
					`cd wt; ${COMMIT}`,
				],
				ASK,
			);
			expectAsks([`Set-Location ${root}/gone; ${COMMIT}`], ASK, psIn(main));
		},
		TIMEOUT,
	);

	it(
		"asks when the target is not literal",
		() => {
			expectAsks(
				[
					`cd $D; ${COMMIT}`,
					`cd "$(echo ${wt})"; ${COMMIT}`,
					`cd ${root}/w[t]; ${COMMIT}`,
					`cd ${root}/{wt,x}; ${COMMIT}`,
					`cd -; ${COMMIT}`,
					`cd ~someone; ${COMMIT}`,
					`cd '$HOME'; ${COMMIT}`,
					`cd ${wt} sub; ${COMMIT}`,
					`cd -z ${wt}; ${COMMIT}`,
					`pushd -n ${wt}; ${COMMIT}`,
				],
				ASK,
			);
		},
		TIMEOUT,
	);

	it(
		"asks when an earlier command may remove the folder or change what cd does",
		() => {
			expectAsks(
				[
					`rm -rf ${wt}; cd ${wt}; ${COMMIT}`,
					`git worktree remove ${wt}; cd ${wt}; ${COMMIT}`,
					`mv ${wt} ${root}/y; cd ${wt}; ${COMMIT}`,
					`A=$(rm -rf ${wt}); cd ${wt}; ${COMMIT}`,
					`echo "$(rm -rf ${wt})"; cd ${wt}; ${COMMIT}`,
					`cat <<EOF; cd ${wt}; ${COMMIT}\n$(rm -rf ${wt})\nEOF`,
					`cd() { :; }; cd ${wt}; ${COMMIT}`,
					`function cd { :; }; cd ${wt}; ${COMMIT}`,
					`alias cd=:; cd ${wt}; ${COMMIT}`,
					`set -r; cd ${wt}; ${COMMIT}`,
					`export CDPATH=${root}; cd ../wt; ${COMMIT}`,
					`./setup.sh; cd ${wt}; ${COMMIT}`,
				],
				ASK,
			);
			expectAsks(
				[
					`Remove-Item -Recurse ${wt}; cd ${wt}; ${COMMIT}`,
					`$x = ./clean.ps1; cd ${wt}; ${COMMIT}`,
					`Set-Alias cd echo; cd ${wt}; ${COMMIT}`,
				],
				ASK,
				psIn(main),
			);
		},
		TIMEOUT,
	);

	it(
		"asks when the change may not run at all",
		() => {
			expectAsks(
				[
					`false && cd ${wt}; ${COMMIT}`,
					`test -d x && cd ${wt}; ${COMMIT}`,
					`(test -d x) && cd ${wt}; ${COMMIT}`,
					`true || cd ${wt}; ${COMMIT}`,
					`A=$(cat x) && cd ${wt}; ${COMMIT}`,
					`if test -d x; then cd ${wt}; fi; ${COMMIT}`,
					`if test -d x\nthen\ncd ${wt}\nfi\n${COMMIT}`,
					`for f in *.none; do cd ${wt}; done; ${COMMIT}`,
					`cd ${wt} > ${root}/gone/log; ${COMMIT}`,
					`cd ${wt} < ${root}/gone/log; ${COMMIT}`,
				],
				ASK,
			);
		},
		TIMEOUT,
	);

	it(
		"asks for a change in a group, a pipeline or a wrapper string",
		() => {
			expectAsks(
				[
					`(cd ${wt}); ${COMMIT}`,
					`{ cd ${wt}; }; ${COMMIT}`,
					`cd ${wt} | cat; ${COMMIT}`,
					`cd ${wt} & ${COMMIT}`,
					`bash -c "cd ${wt}; git commit -m x"`,
				],
				ASK,
			);
		},
		TIMEOUT,
	);

	it.runIf(WINDOWS)(
		"asks for a path the shell reads otherwise than the hook",
		() => {
			expectAsks(
				[
					`cd ${backslashed(wt)}; ${COMMIT}`,
					`cd /mnt${gitBash(wt)}; ${COMMIT}`,
					`cd ${wt.slice(0, 2)}; ${COMMIT}`,
				],
				ASK,
			);
			expectAsks([`cd ${gitBash(wt)}; ${COMMIT}`], ASK, psIn(main));
		},
		TIMEOUT,
	);

	it("asks for a relative folder while the session has a CDPATH", () => {
		const answer = (command) => decideHere(bashEvent(command)).stdout;
		approvedWorktree(main, `${main}/inner`, "feat/d");
		expect(answer(`cd inner; ${COMMIT}`)).toBe("");
		const before = process.env.CDPATH;
		process.env.CDPATH = root;
		try {
			// The folder is there, but the shell may go to another one of that name.
			expect(answer(`cd inner; ${COMMIT}`)).toContain(ASK);
			expect(answer(`cd ./inner; ${COMMIT}`)).toBe("");
			expect(answer(`cd ${wt}; ${COMMIT}`)).toBe("");
		} finally {
			if (before === undefined) delete process.env.CDPATH;
			else process.env.CDPATH = before;
		}
	});
});

/** The bash of git on Windows, where a plain `bash` may be the WSL launcher. */
const BASH = WINDOWS
	? join(git(main, "--exec-path"), "..", "..", "..", "bin", "bash.exe")
	: "bash";
const PWSH = "pwsh";
const shells = {
	bash: (command) => spawnSync(BASH, ["-c", command], { cwd: main }),
	pwsh: (command) =>
		spawnSync(PWSH, ["-NoProfile", "-Command", command], { cwd: main }),
};
const HAS_PWSH = !spawnSync(PWSH, ["-Version"]).error;
const EMPTY = "git commit -q --allow-empty -m x";

/** The cases whose commit, run in the real shell, does not land on `main`. */
function notOnMain(shell, cases) {
	const commits = () => git(main, "rev-list", "--count", "main");
	return cases.filter((command) => {
		const before = commits();
		shells[shell](command);
		return commits() === before;
	});
}

describe("a commit that the real shell makes on main", () => {
	it(
		"asks in Bash",
		() => {
			const cases = [
				`Cd ../wt; ${EMPTY}`,
				`PUSHD ../wt; ${EMPTY}`,
				`pushd -L ../wt; ${EMPTY}`,
				`cd ../wt -L; ${EMPTY}`,
				`cd$NOPE_X-x ../wt; ${EMPTY}`,
				`UID=1000 && cd ../wt\n${EMPTY}`,
				`UID=1000; cd ../wt\n${EMPTY}`,
				`export EUID=1000 && cd ../wt\n${EMPTY}`,
				`PPID=1 && cd ../wt\n${EMPTY}`,
				`"A=1" && cd ../wt\n${EMPTY}`,
				`A=1 > ../gone/x && cd ../wt; ${EMPTY}`,
				`echo $((1/0)); cd ../wt\n${EMPTY}`,
				`echo \${A.b}; cd ../wt\n${EMPTY}`,
				`cd ../wt >&7; ${EMPTY}`,
				`cd ../wt 2>&9; ${EMPTY}`,
				`cd ../wt && true & ${EMPTY}; wait`,
				`cd ../wt && { true; } & ${EMPTY}; wait`,
				`git rev-parse nope && cd ../wt; ${EMPTY}`,
			];
			// An old bash (3.2 on macOS) takes `cd <folder> -L` and goes there; a newer one
			// refuses it. The hook does not know which one runs, so it asks for both.
			const takesTwo = shells.bash("cd . -L").status === 0;
			const elsewhere = takesTwo ? [`cd ../wt -L; ${EMPTY}`] : [];
			expect.soft(notOnMain("bash", cases)).toEqual(elsewhere);
			expectAsks(cases, ASK);
		},
		TIMEOUT,
	);

	it.runIf(HAS_PWSH)(
		"asks in PowerShell",
		() => {
			const cases = [
				`cd ../wt & ${EMPTY}`,
				`Set-Location ../wt & ${EMPTY}`,
				`cd ../wt &\n${EMPTY}`,
				`cd ../wt && Write-Output x & ${EMPTY}`,
				`git log --% --format=%h; cd ../wt\n${EMPTY}`,
				`git status --% -s; cd ../wt\n${EMPTY}`,
				`echo --% hi; cd ../wt\n${EMPTY}`,
				`echo a,\ncd ../wt\n${EMPTY}`,
				`echo "a", # more\ncd ../wt\n${EMPTY}`,
				`git rev-parse nope && cd ../wt; ${EMPTY}`,
			];
			expect.soft(notOnMain("pwsh", cases)).toEqual([]);
			expectAsks(cases, ASK, psIn(main));
		},
		TIMEOUT,
	);

	it(
		"asks for a new branch after a background change in PowerShell",
		() => {
			mkdirSync(`${root}/plain`, { recursive: true });
			expectAsks(["cd ../plain & git switch -q -c zz"], OUTWARD, psIn(main));
		},
		TIMEOUT,
	);
});

describe("git commands that only read before a sure change", () => {
	it(
		"are silent",
		() => {
			expectSilent([
				...["status --short", "log -3 --oneline", "diff", "show HEAD"].map(
					(read) => `git ${read}; cd ${wt}; ${COMMIT}`,
				),
				`git rev-parse HEAD; git ls-files | head -3; cd ${wt}; ${COMMIT}`,
				`git branch --show-current; git worktree list; cd ${wt}; ${COMMIT}`,
				`A=$(git describe --always); cd ${wt} 2>&1; ${COMMIT}`,
			]);
			expectSilent(
				[
					`git status; cd ${wt}; ${COMMIT}`,
					`cd ${wt} 2>$null; ${COMMIT}`,
					`cd ${wt} > $null; ${COMMIT}`,
					`& git status; cd ${wt}; ${COMMIT}`,
				],
				psIn(main),
			);
		},
		TIMEOUT,
	);

	it(
		"ask for any other git command, or a git option before the subcommand",
		() => {
			expectAsks(
				[
					"fetch",
					"stash",
					"clean -fdx",
					"checkout -- .",
					"branch -d x",
					"worktree list x",
					"worktree prune",
					"-C . status",
					"-c color.ui=never status",
				].map((other) => `git ${other}; cd ${wt}; ${COMMIT}`),
				ASK,
			);
			expectAsks([`GIT status; cd ${wt}; ${COMMIT}`], ASK);
			expectAsks([`git status && cd ${wt}; ${COMMIT}`], GATE);
		},
		TIMEOUT,
	);
});

describe("where a commit really runs", () => {
	it(
		"asks for a worktree whose own branch is not approved",
		() => {
			expectAsks(
				[`cd ${onMain}; ${COMMIT}`, `cd ${onMain} && ${COMMIT}`],
				GATE,
				in_(work),
			);
		},
		TIMEOUT,
	);

	it(
		"asks for a commit after a change back, and for every push",
		() => {
			expectAsks([`cd ${wt}; ls; cd ${main}; ${COMMIT}`], GATE);
			expectAsks([`cd ${wt}; git push`, `cd ${wt} && git push`], OUTWARD);
		},
		TIMEOUT,
	);
});
