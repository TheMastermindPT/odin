// tests/helpers/run-window.mjs: feature `alpha` (next-fixtures.mjs) in a linked worktree of
// its own, `odin run` in-process with the fake Claude (fake-claude.mjs), and the windows
// that show its questions: the real cycle hook gets what Claude Code sends for a panel.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { nightDir, stateFile, stateText } from "../../skills/_shared/night.mjs";
import { toEnvelope } from "../../src/contract.ts";
import { runCommand, runFeature } from "../../src/run.ts";
import { fakeClaude } from "./fake-claude.mjs";
import { commit, withRunner, world } from "./next-fixtures.mjs";
import { commonDirOf, git, gitDirOf } from "./status.mjs";
import { scaled } from "./timeout.mjs";

const HOOK = fileURLToPath(
	new URL("../../hooks/record-cycle-event.mjs", import.meta.url),
);

/** A question that is none of `odin run`. */
export const GAMES = JSON.stringify({
	questions: [
		{
			question: "Which games?",
			header: "Games",
			multiSelect: false,
			options: [{ label: "Recent" }, { label: "Old" }],
		},
	],
});

/** Under `root`: feature alpha to build in `linked` (`dir`), and a second linked worktree
    `other` with nothing in it. */
export const twoWorktrees = (root, documents = {}) => {
	const { dir: main } = world(root, { build: false, ...documents });
	git(main, "switch", "-q", "main");
	const [dir, other] = [`${root}/linked`, `${root}/other`];
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	git(main, "worktree", "add", "-q", "-b", "feat/other", other, "main");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { root, main, dir, other, claude: fakeClaude(`${root}/bin`) };
};

/** Turns the night of `repo` on: it began an hour ago and ends in two. */
export const nightOn = (repo, given = {}) => {
	const [from, until] = [-1, 2].map(
		(hours) => new Date(Date.now() + hours * 60 * 60 * 1000),
	);
	const common = commonDirOf(repo);
	mkdirSync(nightDir(common), { recursive: true });
	writeFileSync(stateFile(common), stateText(from, until, given));
};

export const nightOff = (repo) => rmSync(stateFile(commonDirOf(repo)));

/** The slice as its session leaves it: its tests, then its code. */
export const build = (w) => {
	commit(
		w.dir,
		"tests/a.test.mjs",
		'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
		"s1 tests",
	);
	commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
};

/** `odin run ...args` in `dir`, `late` ms from now; `during` is one act per wait, given what
    moves the clock on and the lines said so far; one that gives false is done again at the
    next, and `wait` stands for the wait that Ctrl+C can
    end. A run that takes more than `most` ms is a failed test. */
export const run = (
	w,
	args = [],
	{ dir = w.dir, during = [], late = 0, wait, most = 200_000 } = {},
) => {
	const said = [];
	const left = [...during];
	let skipped = late;
	const skip = (ms) => {
		skipped += ms;
	};
	const end = Date.now() + scaled(most);
	const outcome = runFeature(args, {
		cwd: dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: () => Date.now() + skipped,
		...(wait === undefined ? {} : { wait }),
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			if (left[0]?.(skip, said) !== false) left.shift();
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	const { summary, diagnostics, data } = envelope;
	const told = [summary, ...diagnostics].join("\n");
	return { exitCode, envelope, data, said, told, text: outcome.text ?? "" };
};

/** The nth call of the fake, ended with `words`. */
export const turn = (w, n, words) => [atCall(w, n, () => w.claude.end(words))];

/** Does `act` once the fake was called `n` times. Until then it only says so: the run may
    look once more at the call before, whose end it has not seen yet. */
export const atCall = (w, n, act) => () => {
	if (w.claude.calls().length < n) return false;
	act();
	return true;
};

/** The slice built by its session: the run stops at the acceptance. */
export const builtToAccept = (w, args = [], dir = w.dir) => {
	const during = [
		() => {
			w.claude.called(1);
			build(w);
			w.claude.end();
		},
	];
	const stop = run(w, args, { dir, during });
	expect(stop.data?.id, stop.told).toMatch(/\.d$/);
	return stop.data;
};

/** The cycle hook gets `event` about the panel `asked` in the window `session`. */
const hook = (cwd, session, asked, event) => {
	const { questions } = JSON.parse(asked);
	const { status, stdout } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
			tool_name: "AskUserQuestion",
			tool_use_id: `toolu_${session}`,
			session_id: session,
			cwd,
			tool_input: { questions },
			...event(questions),
		}),
		encoding: "utf-8",
	});
	expect([status, stdout]).toEqual([0, ""]);
};

/** A window shows the panel; it is answered only by `answered`. */
export const shown = (cwd, session, asked) =>
	hook(cwd, session, asked, () => ({ hook_event_name: "PreToolUse" }));

/** The developer picks `label` for the first question of the panel. */
export const answered = (cwd, session, asked, label) =>
	hook(cwd, session, asked, ([{ question }]) => ({
		hook_event_name: "PostToolUse",
		tool_response: { answers: { [question]: label } },
	}));

export const markersOf = (w) => {
	const folder = join(commonDirOf(w.main), "odin", "asks");
	return existsSync(folder) ? readdirSync(folder) : [];
};

/** What is kept as the last human answer of the worktree `dir`, or null. */
export const answerOf = (dir) => {
	const file = `${gitDirOf(dir)}/odin/last-answer.json`;
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : null;
};
