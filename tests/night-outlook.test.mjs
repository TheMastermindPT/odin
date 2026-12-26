// tests/night-outlook.test.mjs: what `odin night on` says of each worktree with a feature
// (src/night-outlook.ts): whether it will go on, with how much and by which command, or
// why it will not. The rule behind every case: the answer is that of the run itself, and
// nothing is started or written to find it. The real `claude` is never called.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { approved, S2, sliceText } from "./helpers/next-fixtures.mjs";
import {
	accept,
	branchOf,
	DOC,
	isThere,
	pick,
	TRIAL,
	waitingWorld,
} from "./helpers/night-fixtures.mjs";
import { run, turn, twoWorktrees } from "./helpers/run-window.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-night-outlook-");
beforeEach(() => vi.stubEnv("ODIN_QUEUE_DIR", `${temp()}/person`));
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const evening = () => waitingWorld(temp(), { night: false });
const nightOn = (w, args = [], cwd = w.main) => {
	const { text, exitCode } = runCli(["night", "on", ...args], { cwd });
	expect(exitCode, text).toBe(0);
	return text;
};
const lineOf = (text, slug = "alpha") =>
	text.split("\n").find((line) => line.startsWith(`- ${slug} `)) ?? text;

describe("a feature that goes on", () => {
	it(
		"is told with its approved slices, the trials after them, and the command that starts it",
		() => {
			const w = evening();
			const doc = { contracts: ["s2-v1"], buildBranch: "feat/s1" };
			approved(w.main, S2, sliceText(doc), ["s2-v1"]);
			const text = nightOn(w);
			expect(lineOf(text)).toMatch(
				/^- alpha \(.*linked\): goes on with s2 .*: 1 approved slice, then no trial/,
			);
			expect(lineOf(text)).toContain(`odin run --worktree="${w.dir}"`);
			expect(text).toContain("Nothing moves until odin run is started");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"counts what the plan names after the approved slices as trials, also for a night that starts later",
		() => {
			const w = evening();
			const line = lineOf(nightOn(w, ["--from", soon()], w.dir));
			expect(line).toMatch(
				/goes on with s2 .*: no approved slice, then 1 trial/,
			);
			// From its own folder the command needs no path.
			expect(line).toMatch(/start: odin run$/);
			expect(branchOf(w.dir)).toBe("feat/s1");
		},
		TIMEOUT,
	);

	it(
		"with no trials where git tracks the slice files, and the reason",
		() => {
			const w = evening();
			git(w.main, "add", "-f", ".odin/artifacts/features/alpha/intent.md");
			expect(lineOf(nightOn(w))).toMatch(
				/no approved slice, then no trial \(.*trials need \.odin\/ ignored\)/,
			);
		},
		TIMEOUT,
	);
});

/** An hour from now, as the clock shows it. */
const soon = () => {
	const at = new Date(Date.now() + 60 * 60 * 1000);
	return at.toTimeString().slice(0, 5);
};

describe("a feature that does not go on is told with the reason", () => {
	const aside = `ODIN-QUESTION {"aside":true,"questions":[{"question":"Which games?","header":"G","multiSelect":false,"options":[{"label":"A"},{"label":"B"}]}]}`;

	it(
		"uncommitted files that the run did not leave",
		() => {
			const w = evening();
			put(w.dir, "src/new.mjs", "half\n");
			expect(lineOf(nightOn(w))).toMatch(
				/does not go on: .*1 uncommitted file/,
			);
		},
		TIMEOUT,
	);

	it(
		"his no to the result",
		() => {
			const w = evening();
			pick(w, run(w), "2. Request changes");
			expect(lineOf(nightOn(w))).toMatch(
				/does not go on: you said "2\. Request changes" .*what to change/,
			);
		},
		TIMEOUT,
	);

	it(
		"a contract that waits, where git tracks the slice files",
		() => {
			const w = evening();
			put(w.main, S2, sliceText(DOC));
			git(w.main, "add", "-f", S2);
			const line = lineOf(nightOn(w));
			expect(line).toContain("does not go on");
			expect(line).toMatch(/02-.*trials need \.odin\/ ignored/);
			expect(isThere(w, TRIAL)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"an intent that is not approved",
		() => {
			const w = evening();
			const intent = ".odin/artifacts/features/alpha/intent.md";
			const text = `---\nbranch: feat/alpha\nstatus: ready\nlane: normal\nlane_reasons: '["x"]'\n---\n# Alpha\n\nNew text\n`;
			put(w.main, intent, text);
			expect(lineOf(nightOn(w))).toMatch(/does not go on: .*intent\.md/);
		},
		TIMEOUT,
	);

	it(
		"the main checkout, where no run may work",
		() => {
			const w = evening();
			git(w.dir, "switch", "-q", "--detach");
			git(w.main, "switch", "-q", "feat/s1");
			expect(lineOf(nightOn(w))).toMatch(
				/does not go on: .*needs a linked worktree/,
			);
		},
		TIMEOUT,
	);

	it(
		"a question that its session left open for him",
		() => {
			const w = evening();
			accept(w, ".odin/artifacts/features/alpha/slices/01-s1.md", w.Y);
			run(w, [], { during: turn(w, 1, aside) });
			expect(lineOf(nightOn(w))).toMatch(/does not go on: .*Which games\?/);
		},
		TIMEOUT,
	);
});

it(
	"with no feature in any worktree it says that nothing will move",
	() => {
		const w = twoWorktrees(temp());
		git(w.dir, "switch", "-q", "--detach");
		expect(nightOn(w)).toContain("No worktree has a feature");
	},
	TIMEOUT,
);
