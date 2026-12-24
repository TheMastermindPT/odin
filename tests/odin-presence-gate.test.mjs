// tests/odin-presence-gate.test.mjs — the outward-action hook
// (hooks/approve-outward-actions.mjs) gates commits and branch creations only in a
// repository that uses odin (`.odin/` at its top, or at its main worktree's top),
// keeps every other outward ask everywhere, and stays quiet on the skills' own
// metadata call. Seam: the hook process, event JSON on stdin.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { pathParts } from "../hooks/approve-outward-actions.mjs";
import { git, initRepo, makeFixtures } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "approve-outward-actions.mjs");
const TIMEOUT = scaled(120_000);

const OUTWARD = "[odin-hook] outward action: ";
const BROKEN = "[odin-hook] broken input:";
const COMMIT_GATE = "[odin-hook] commit off an approved branch:";
const CREATION = `${OUTWARD}branch creation`;

// FX repositories use odin; the ones below show the other cases.
const FX = makeFixtures();
afterAll(() => FX.cleanup());
const plainRepo = initRepo(`${FX.root}/no-odin`);
// An odin repository whose `.odin/` is ignored: a linked worktree has none of its own.
const odinMain = initRepo(`${FX.root}/odin-main`, { odin: true });
git(odinMain, "worktree", "add", "-q", "-b", "wt", "../odin-linked");
const linked = `${FX.root}/odin-linked`;
// A `.git` file that names no gitdir: whether odin is used cannot be told.
const unsure = `${FX.root}/unsure`;
mkdirSync(unsure);
writeFileSync(`${unsure}/.git`, "not a gitdir line\n");

// A repository without odin holding links (junctions; directory symlinks off
// Windows) into an odin repository with an unapproved branch: `link` to its top,
// `deep` to its `sub/` folder, whose path text never passes the `.git` above it.
const linkHost = initRepo(`${FX.root}/link-host`);
mkdirSync(`${FX.x}/sub`);
const linkSkip = (() => {
	try {
		symlinkSync(FX.x, `${linkHost}/link`, "junction");
		symlinkSync(`${FX.x}/sub`, `${linkHost}/deep`, "junction");
		return undefined;
	} catch (error) {
		return `cannot create a link here (${error?.code})`;
	}
})();

// A repository made with `--separate-git-dir`, with `.odin/` in its main worktree:
// its common dir is not named `.git`, so its linked worktree cannot find the main one.
const separateMain = `${FX.root}/sep-main`;
git(
	FX.root,
	"init",
	"-q",
	"--separate-git-dir",
	`${FX.root}/sep-store`,
	separateMain,
);
mkdirSync(`${separateMain}/.odin`);
git(
	separateMain,
	"-c",
	"user.name=f",
	"-c",
	"user.email=f@example.invalid",
	"commit",
	"-q",
	"--allow-empty",
	"-m",
	"init",
);
git(separateMain, "worktree", "add", "-q", "-b", "sep", "../sep-linked");
const separateLinked = `${FX.root}/sep-linked`;
// A linked worktree whose gitdir lost its `commondir` file.
const lostMain = initRepo(`${FX.root}/lost-main`, { odin: true });
git(lostMain, "worktree", "add", "-q", "-b", "lost", "../lost-linked");
const lostLinked = `${FX.root}/lost-linked`;
for (const id of readdirSync(`${lostMain}/.git/worktrees`))
	rmSync(`${lostMain}/.git/worktrees/${id}/commondir`);

/** The hook's reason for `command` run in `cwd`, or "" for no opinion. */
function reasonFor(command, cwd = plainRepo, tool = "Bash") {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd }),
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	expect(res.status, command).toBe(0);
	if (res.stdout === "") return "";
	return JSON.parse(res.stdout).hookSpecificOutput.permissionDecisionReason;
}

/** Each command's reason, keyed by command, for one soft comparison. */
const reasons = (commands, cwd, tool) =>
	Object.fromEntries(commands.map((c) => [c, reasonFor(c, cwd, tool)]));

/** Every command asks with a reason starting with `prefix`. */
function expectAsks(commands, prefix, cwd, tool) {
	const got = reasons(commands, cwd, tool);
	const want = Object.fromEntries(
		commands.map((c) => [c, expect.stringMatching(`^${regexQuote(prefix)}`)]),
	);
	expect.soft(got).toEqual(want);
}

function expectSilent(commands, cwd, tool) {
	const got = reasons(commands, cwd, tool);
	expect.soft(got).toEqual(Object.fromEntries(commands.map((c) => [c, ""])));
}

const regexQuote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CREATIONS = [
	"git checkout -b feat/new",
	"git switch -c feat/new",
	"git branch feat/new",
	"git stash branch feat/new",
];

describe("a repository without .odin/", () => {
	it(
		"lets commits and branch creations run without asking",
		() => {
			expectSilent([
				"git commit -m x",
				"git add f.txt && git commit -m x",
				"git checkout main && git commit -m x",
				...CREATIONS,
				"git checkout -b a && git commit -m x",
			]);
			expectSilent(
				["git commit -m x", "git switch -c feat/new"],
				plainRepo,
				"PowerShell",
			);
		},
		TIMEOUT,
	);

	it(
		"still asks for a push, a gh write and a branch deletion",
		() => {
			expectAsks(
				["git push", "git checkout -b a && git push"],
				`${OUTWARD}git push`,
			);
			expectAsks(
				["gh pr create --title t --body b", "gh issue create -t t -b b"],
				OUTWARD,
			);
			expectAsks(["git branch -d feat/old"], `${OUTWARD}branch deletion`);
		},
		TIMEOUT,
	);

	it(
		"asks where a commit or a creation reaches an odin repository",
		() => {
			expectAsks(
				[`cd ${FX.x} && git commit -m x`, `git -C ${FX.x} commit -m x`],
				COMMIT_GATE,
			);
			expectAsks(
				[`cd ${FX.x} && git checkout -b z`, `git -C ${FX.x} switch -c z`],
				CREATION,
			);
		},
		TIMEOUT,
	);

	it(
		"keeps gating a linked worktree whose main worktree has .odin/",
		() => {
			expectAsks(["git commit -m x"], COMMIT_GATE, linked);
			expectAsks(CREATIONS, CREATION, linked);
		},
		TIMEOUT,
	);

	it(
		"asks when a linked worktree's main worktree cannot be found",
		() => {
			for (const cwd of [separateLinked, lostLinked])
				expectAsks(
					["git commit -m x", "git checkout -b z"],
					"[odin-hook] ",
					cwd,
				);
		},
		TIMEOUT,
	);

	it(
		"keeps asking, as broken, when it cannot tell whether .odin/ exists",
		() => {
			expectAsks(["git commit -m x", "git checkout -b z"], BROKEN, unsure);
			expectAsks([`cd ${FX.missing} && git checkout -b z`], BROKEN, FX.ok);
		},
		TIMEOUT,
	);

	// Until 0.3.0 these asked in a repository without odin too, where nothing is gated.
	it(
		"asks for a creation it cannot place only where the command may reach odin",
		() => {
			const unplaced = [
				"bash -c 'git checkout -b z'",
				"git -c alias.nb='checkout -b' nb z",
				"source env.sh && git checkout -b z",
			];
			expectAsks(unplaced, OUTWARD, FX.ok);
			expectSilent(
				[...unplaced, `cd ${FX.missing} && git checkout -b z`],
				plainRepo,
			);
		},
		TIMEOUT,
	);
});

describe("a link from a repository without .odin/ into one with it", () => {
	it.skipIf(linkSkip !== undefined)(
		"gates the odin repository the link leads to",
		() => {
			expectAsks(
				["cd link && git commit -m x", "cd deep && git commit -m x"],
				COMMIT_GATE,
				linkHost,
			);
			expectAsks(
				[
					"git -C link switch -c feat",
					"cd link/sub && git branch feat2",
					"git -C deep switch -c feat",
					"cd deep && git branch feat2",
				],
				CREATION,
				linkHost,
			);
		},
		TIMEOUT,
	);

	it.skipIf(linkSkip !== undefined)(
		"asks when `..` follows the link, where the shell and git may disagree",
		() => {
			expectAsks(
				[
					"cd link/.. && git commit -m x",
					"git -C link/.. switch -c feat",
					"cd link/sub/../.. && git branch feat2",
				],
				"[odin-hook] ",
				linkHost,
			);
		},
		TIMEOUT,
	);
});

describe("path parts as the platform's shell reads them", () => {
	it("splits on a backslash only on Windows", () => {
		expect(pathParts("link\\name/..", "linux")).toEqual(["link\\name", ".."]);
		expect(pathParts("link\\name/..", "win32")).toEqual(["link", "name", ".."]);
	});
});

describe("the skills' own metadata call", () => {
	const CALL =
		'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git';

	it(
		"gives no opinion on the call as the skills write it",
		() => {
			const calls = [
				CALL,
				`${CALL} recent .odin/artifacts/research 4 recent .odin/artifacts/solutions 4`,
			];
			expectSilent(calls, FX.ok);
			expectSilent(calls, FX.ok, "PowerShell");
		},
		TIMEOUT,
	);

	it(
		"keeps any other computed script or added command under the general rule",
		() => {
			expectAsks(
				[
					'node "${OTHER_ROOT}/skills/_shared/skill-context.mjs" now git',
					'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/other.mjs" now git',
					'node "$(pwd)/skills/_shared/skill-context.mjs" now git',
				],
				BROKEN,
				FX.ok,
			);
			expectAsks(
				[`${CALL}; git push`, `${CALL} && git push`],
				`${OUTWARD}git push`,
				FX.ok,
			);
		},
		TIMEOUT,
	);
});
