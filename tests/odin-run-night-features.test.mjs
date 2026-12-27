// tests/odin-run-night-features.test.mjs: a feature that waits for the developer at night
// makes room for another one (src/run-other.ts). The rules behind every case: only one that
// `odin run` was at goes on, never one that the developer has open or stopped, and none when
// what stopped the run holds for all. The real `claude` is never called.

import { writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { afterEach, expect, it } from "vitest";
import { logAt } from "../src/run-fleet.ts";
import { readRepo } from "../src/status-git.ts";
import { result } from "./helpers/fake-claude.mjs";
import { approved, intentText, sliceText } from "./helpers/next-fixtures.mjs";
import {
	atCall,
	GAMES,
	nightOn,
	run,
	turn,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

/** The owner of a run whose process is gone. */
const DEAD = JSON.stringify({
	pid: 2 ** 22 + 1,
	host: hostname(),
	started_at: new Date(),
});

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-night-features-");
afterEach(clean);

const asks = (json = GAMES) => `I read it.\n\nODIN-QUESTION ${json}`;
const aside = JSON.stringify({ aside: true, ...JSON.parse(GAMES) });

const BETA = ".odin/artifacts/features/beta";
/** Feature beta in the worktree `other`; a session of it asked by day when `isBegun`. */
const twoFeatures = ({ isBegun }) => {
	const w = twoWorktrees(temp());
	const intent = intentText({ branch: "feat/beta" });
	approved(w.main, `${BETA}/intent.md`, intent, ["alpha"]);
	const slice = { contracts: ["b-v1"], branch: "feat/beta" };
	const text = sliceText({ ...slice, buildBranch: "feat/other" });
	const own = text.replace("src/a.mjs", "src/b.mjs");
	approved(w.main, `${BETA}/slices/01-b1.md`, own, ["b-v1"]);
	if (isBegun) run(w, [], { dir: w.other, during: turn(w, 1, asks()) });
	nightOn(w.main);
	return { ...w, first: w.claude.calls().length + 1 };
};

it(
	"another one that odin run was at goes on",
	() => {
		const w = twoFeatures({ isBegun: true });
		const stop = run(w, [], {
			during: [
				...turn(w, w.first, asks(aside)),
				...turn(w, w.first + 1, asks(aside)),
			],
		});
		const [, alpha, beta, ...more] = w.claude.calls();
		expect(more).toEqual([]);
		expect(alpha.cwd).toMatch(/linked$/);
		expect(beta).toMatchObject({
			turn: "--resume",
			cwd: expect.stringMatching(/other$/),
		});
		expect(stop.data.stopped).toBe("question");
		expect(stop.said.join("\n")).toMatch(/goes on with .*other/);
	},
	TIMEOUT,
);

it.each([
	[
		"a Claude window is open in its worktree",
		({ other }) =>
			JSON.stringify([
				{ sessionId: "x", pid: process.pid, cwd: other, name: "work" },
			]),
		/other is left alone: a Claude session is open there/,
	],
	[
		"Claude Code does not say which sessions are open",
		() => "no such command",
		/other is left alone: .*does not say/,
	],
])(
	"but not when %s",
	(_, agents, told) => {
		const w = twoFeatures({ isBegun: true });
		writeFileSync(`${w.root}/bin/agents.txt`, agents(w));
		const stop = run(w, [], { during: turn(w, w.first, asks(aside)) });
		expect(w.claude.calls()).toHaveLength(w.first);
		expect(stop.said.filter((line) => told.test(line))).toHaveLength(1);
	},
	TIMEOUT,
);

it.each([
	[
		"was killed or stopped with Ctrl+C",
		(folder) => put(folder, "lock/owner.json", DEAD),
	],
	[
		"was stopped with Ctrl+C while it waited",
		(folder) => put(folder, "stopped.json", "{}\n"),
	],
])(
	"but not one whose own odin run %s",
	(_, leaves) => {
		const w = twoFeatures({ isBegun: true });
		const { commonDir } = readRepo(w.main);
		leaves(logAt({ commonDir, root: w.main }, w.other).root);
		const stop = run(w, [], { during: turn(w, w.first, asks(aside)) });
		expect(w.claude.calls()).toHaveLength(w.first);
		expect(stop.said.join("\n")).toMatch(/other is left alone: .*was stopped/);
		// Started again by hand, it goes on.
		run(w, [], { dir: w.other, during: turn(w, w.first + 1, asks(aside)) });
		expect(w.claude.calls()).toHaveLength(w.first + 1);
	},
	TIMEOUT,
);

it(
	"but not when Claude's usage limit stops the run: it holds for every feature",
	() => {
		const w = twoFeatures({ isBegun: true });
		const at = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
		const month = at.toLocaleString("en", { month: "short", timeZone: "UTC" });
		const day = `${month} ${at.getUTCDate()}`;
		const words = `You've hit your weekly limit · resets ${day}, 11pm (UTC)`;
		const limited = atCall(w, w.first, () =>
			w.claude.stop({ lines: [result(words, { is_error: true })] }),
		);
		const stop = run(w, [], { during: [limited] });
		expect(stop.exitCode).toBe(2);
		expect(stop.told).toContain("usage limit");
		expect(w.claude.calls()).toHaveLength(w.first);
		expect(stop.said.join("\n")).not.toContain("other is left alone");
	},
	TIMEOUT,
);

it(
	"but not one that the developer never started",
	() => {
		const w = twoFeatures({ isBegun: false });
		run(w, [], { during: turn(w, w.first, asks(aside)) });
		expect(w.claude.calls()).toHaveLength(1);
	},
	TIMEOUT,
);
