// tests/odin-presence-gate.test.mjs — the outward-action hook
// (hooks/approve-outward-actions.mjs) gates commits and branch creations only in a
// repository that uses odin (`.odin/` at its top, or at its main worktree's top),
// keeps every other outward ask everywhere, and stays quiet on the skills' own
// metadata call. Seam: the hook process, event JSON on stdin.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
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
		"keeps asking, as broken, when it cannot tell whether .odin/ exists",
		() => {
			expectAsks(["git commit -m x", "git checkout -b z"], BROKEN, unsure);
			expectAsks([`cd ${FX.missing} && git checkout -b z`], BROKEN);
		},
		TIMEOUT,
	);

	it(
		"asks for a creation it cannot place, as before",
		() => {
			expectAsks(
				[
					"bash -c 'git checkout -b z'",
					"git -c alias.nb='checkout -b' nb z",
					"source env.sh && git checkout -b z",
				],
				OUTWARD,
			);
		},
		TIMEOUT,
	);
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
