// tests/night-outlook.test.mjs: what `odin night on` says of each worktree with a feature
// (src/night-outlook.ts): whether it will go on, with how much and by which command, or
// why it will not. The rule behind every case: the answer is that of the run itself, and
// nothing is started or written to find it. The real `claude` is never called.

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { runCli } from "../src/cli.ts";
import { takeLock } from "../src/preserve-lock.ts";
import { RunLog } from "../src/run-log.ts";
import { readRepo } from "../src/status-git.ts";
import {
	approved,
	intentText,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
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
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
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
	text.split("\n").find((line) => line.startsWith(`- ${slug}: `)) ?? text;

/** The shells of this computer: each with the call that runs the script `file`. */
const shells = () => {
	const isWindows = process.platform === "win32";
	const core = execFileSync("git", ["--exec-path"], { encoding: "utf-8" });
	const bash = isWindows
		? join(core.trim(), "../../../bin/bash.exe")
		: "/bin/bash";
	const powershell = isWindows
		? [["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]]
		: [];
	return [[bash], ...powershell];
};

/** What a call of `odin` was given when `command` is pasted in `shell` at `cwd`. */
const pasted = ([program, ...flags], { command, cwd }) => {
	const bin = temp();
	const got = `${bin}/got.json`;
	const stub = `require("node:fs").writeFileSync(${JSON.stringify(got)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));`;
	put(bin, "stub.cjs", stub);
	put(bin, "odin.cmd", '@node "%~dp0stub.cjs" %*\r\n');
	const sh = put(bin, "odin", `#!/bin/sh\nexec node "${bin}/stub.cjs" "$@"\n`);
	chmodSync(sh, 0o755);
	const file = put(bin, "paste.ps1", `${command}\n`);
	const key = Object.keys(process.env).find((k) => /^path$/i.test(k));
	const env = {
		...process.env,
		[key]: `${bin}${delimiter}${process.env[key]}`,
	};
	const res = spawnSync(program, [...flags, file], {
		...{ cwd, env, encoding: "utf-8" },
	});
	expect(res.status, `${program}: ${res.stderr}`).toBe(0);
	return JSON.parse(readFileSync(got, "utf-8"));
};

describe("a feature that goes on", () => {
	it(
		"is told with its approved slices, the trials after them, and the command that starts it",
		() => {
			const w = evening();
			const doc = { contracts: ["s2-v1"], buildBranch: "feat/s1" };
			approved(w.main, S2, sliceText(doc), ["s2-v1"]);
			const text = nightOn(w);
			expect(lineOf(text)).toMatch(
				/^- alpha: goes on with s2 .*: 1 approved slice, then no trial/,
			);
			// The command has a line of its own, and nothing else is on it.
			expect(text.split("\n")).toContain(`odin run --worktree="${w.dir}"`);
			expect(text).toContain("Nothing moves until you start it");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"counts what the plan names after the approved slices as trials, also for a night that starts later",
		() => {
			const w = evening();
			const text = nightOn(w, ["--from", soon()], w.dir);
			expect(lineOf(text)).toMatch(
				/goes on with s2 .*: no approved slice, then 1 trial/,
			);
			// From its own folder the command needs no path.
			expect(text.split("\n")).toContain("odin run");
			expect(branchOf(w.dir)).toBe("feat/s1");
		},
		TIMEOUT,
	);

	it(
		"starts by its command, pasted as it is, from the main checkout and from another worktree",
		() => {
			const w = waitingWorld(`${temp()}/a b`, { night: false });
			for (const cwd of [w.main, w.other]) {
				const { text } = runCli(["night", "on", "--get", "data"], { cwd });
				const { outlook } = JSON.parse(text);
				const { start } = outlook.find((one) => one.feature === "alpha");
				for (const shell of shells()) {
					const { cwd: from, args } = pasted(shell, { command: start, cwd });
					expect(realPosix(from)).toBe(realPosix(w.main));
					expect(args).toEqual(["run", `--worktree=${w.dir}`]);
				}
			}
			const { data } = run(w, [`--worktree=${w.dir}`, "--dry-run"], {
				dir: w.main,
			});
			expect(data.stopped).toBe("dry-run");
		},
		TIMEOUT,
	);

	it(
		"but waits when no more may run at once, which is said beside the others",
		() => {
			const w = evening();
			const night = ["feat/beta", "feat/other", "beta"];
			const [branch, build, slug] = night;
			const at = `.odin/artifacts/features/${slug}`;
			approved(w.main, `${at}/intent.md`, intentText({ branch }), ["alpha"]);
			const own = { contracts: ["b-v1"], branch, buildBranch: build };
			const text = sliceText(own).replace("src/a.mjs", "src/b.mjs");
			approved(w.main, `${at}/slices/01-b1.md`, text, ["b-v1"]);
			const config = (max_features) =>
				put(
					w.main,
					".odin/config.json",
					JSON.stringify({ version: 1, run: { max_features } }),
				);
			config(1);
			const one = nightOn(w);
			expect(lineOf(one)).toMatch(/goes on/);
			expect(lineOf(one, "beta")).toMatch(
				/does not go on: it could go on, but only 1 may run at once \(run\.max_features/,
			);
			expect(one.match(/^odin run/gm)).toHaveLength(1);
			config(2);
			const both = nightOn(w);
			expect(both.match(/^odin run/gm)).toHaveLength(2);
			expect(both).toContain("start each of these");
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
			const text = nightOn(w);
			expect(lineOf(text)).toMatch(/does not go on: .*Which games\?/);
			expect(text).toContain(
				"- alpha: answer what it waits for, told above; then the feature can go on",
			);
		},
		TIMEOUT,
	);
});

const MIN = 60_000;
const clockIn = (minutes) =>
	new Date(Date.now() + minutes * MIN).toTimeString().slice(0, 5);

/** Writes the run log of a worktree that is gone: a session for each of `slices`, `[label,
    minutes of work]`, in two turns with an hour of waiting for an answer and a pause of an
    hour for the usage limit between them, then a session of the whole feature. */
const worked = (w, slices) => {
	let at = Date.now() - 20 * 24 * 60 * MIN;
	const lines = [];
	const add = (line) =>
		lines.push(JSON.stringify({ at: new Date(at).toISOString(), ...line }));
	const start = (label, id, turn) => {
		const step = { id, turn, label, stage: "implement", next: "x", key: id };
		add({ event: "starting", ...step, since: at, answer: null });
	};
	for (const [label, minutes] of slices) {
		const id = `session-${label}`;
		start(label, id, 1);
		at += (minutes / 2) * MIN;
		add({ event: "asked", id, turn: 1, asked: "Which?" });
		at += 60 * MIN;
		start(label, id, 2);
		at += (minutes / 2) * MIN;
		add({ event: "ended", id, turn: 2, outcome: "finished" });
		const until = new Date(at + 60 * MIN).toISOString();
		add({ event: "paused", id, turn: 2, until });
		at += 60 * MIN;
	}
	start("old", "session-old", 1);
	put(commonDirOf(w.main), "odin/run/gone/steps.jsonl", lines.join("\n"));
};
const THREE = [
	["old a", 30],
	["old b", 60],
	["old c", 300],
];

/** What `odin night on` gives for a night of six hours. */
const sixHours = (w) => {
	const args = ["night", "on", "--until", clockIn(360)];
	const { text } = runCli(args, { cwd: w.main });
	const json = runCli([...args, "--get", "data"], { cwd: w.main }).text;
	const data = JSON.parse(json);
	const ends = data.outlook.map(({ runs_out }) =>
		runs_out === null ? null : (Date.parse(runs_out) - Date.now()) / MIN,
	);
	return { text, data, ends };
};
const approveS2Text = (w) => {
	const doc = { contracts: ["s2-v1"], buildBranch: "feat/s1" };
	approved(w.main, S2, sliceText(doc), ["s2-v1"]);
};
const LIST = "Before you sleep, you can answer:";

describe("when the work runs out", () => {
	it(
		"is estimated from the middle working time of a slice, without waits and pauses",
		() => {
			const w = evening();
			approveS2Text(w);
			worked(w, THREE);
			const { text, ends } = sixHours(w);
			expect(Math.abs(ends[0] - 60)).toBeLessThan(5);
			expect(lineOf(text)).toMatch(
				/; likely out of work around \d\d:\d\d \(an estimate\)$/,
			);
			expect(text).toMatch(
				/^From around \d\d:\d\d on nothing will be moving \(an estimate\); the night ends at \d\d:\d\d\.$/m,
			);
		},
		TIMEOUT,
	);

	it(
		"takes off what the sessions of the slice did already, and is silent on an idle end after the night",
		() => {
			const w = evening();
			approveS2Text(w);
			worked(w, [...THREE, ["alpha s2", 40]]);
			// The middle of 30, 40, 60 and 300 is 50.
			expect(Math.abs(sixHours(w).ends[0] - 10)).toBeLessThan(5);
			worked(w, [
				["old a", 500],
				["old b", 600],
				["old c", 700],
			]);
			const { text } = sixHours(w);
			expect(lineOf(text)).toMatch(/; likely enough work until the night ends/);
			expect(text).not.toContain("nothing will be moving");
		},
		TIMEOUT,
	);

	it(
		"is not told from fewer than three finished slices",
		() => {
			const w = evening();
			approveS2Text(w);
			worked(w, THREE.slice(1));
			const { text, ends } = sixHours(w);
			expect(ends).toEqual([null]);
			expect(text).toContain(
				"When the work runs out cannot be told: odin run finished 2 slices here so far, and an estimate needs 3.",
			);
			expect(text).not.toContain("around");
		},
		TIMEOUT,
	);

	it(
		"is told with what is left where an odin run is at work, less the time of its open session",
		() => {
			const w = evening();
			approveS2Text(w);
			worked(w, THREE);
			const log = new RunLog(readRepo(w.dir));
			const step = { id: "now", turn: 1, label: "alpha s2", key: "k" };
			const next = `/odin:implement ${S2}`;
			log.add({
				...{ event: "starting", ...step, stage: "implement", next },
				...{ since: Date.now() - 20 * MIN, answer: null },
			});
			const lock = takeLock(log, new Date(), "odin");
			try {
				const { text, data, ends } = sixHours(w);
				expect(lineOf(text)).toMatch(
					/^- alpha: an odin run is at work there and goes on with s2 \(implement\): 1 approved slice, then no trial; likely out of work around/,
				);
				expect(Math.abs(ends[0] - 40)).toBeLessThan(5);
				expect(data.outlook[0].start).toBe(null);
				// While it waits for the usage limit no time is claimed.
				const until = new Date(Date.now() + 60 * MIN).toISOString();
				log.add({ event: "paused", id: "now", turn: 1, until });
				const paused = sixHours(w);
				expect(paused.ends).toEqual([null]);
				expect(paused.text).not.toContain("nothing will be moving");
			} finally {
				lock.release();
			}
		},
		TIMEOUT,
	);
});

describe("before you sleep", () => {
	it(
		"names the result to accept and the contract to approve, each with what it unblocks",
		() => {
			const w = evening();
			put(w.main, S2, sliceText(DOC));
			const { text, data } = sixHours(w);
			expect(text).toContain(
				[
					LIST,
					"- alpha: accept the result of s1; then the night builds on a result that you have seen",
					"- alpha: approve the contract of s2; then it is no trial any more",
				].join("\n"),
			);
			expect(data.before_sleep.map(({ feature }) => feature)).toEqual([
				"alpha",
				"alpha",
			]);
			expect(text).not.toContain("preparing the next slice");
		},
		TIMEOUT,
	);

	it(
		"has no list where nothing waits, and says that one more slice would help",
		() => {
			const w = twoWorktrees(temp());
			const { text, data } = sixHours(w);
			expect(lineOf(text)).toMatch(/goes on with s1 .*: 1 approved slice/);
			expect(text).not.toContain(LIST);
			expect(data.before_sleep).toEqual([]);
			expect(text).toContain(
				"Nothing more is approved or planned for alpha: preparing the next slice now would give the night more to do.",
			);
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
