// tests/odin-night.test.mjs: `odin night` (src/night.ts), which postpones outward actions
// until the morning, and its line in `odin status`. Each test has its own repository; the
// command runs in this process with a set clock, so an end time never depends on the hour
// the tests run at. What the hook does with it is in approve-outward-night.test.mjs.

import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { commonDirOf, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-night-");
// The folder where odin notes that this person has seen the introduction.
beforeEach(() => vi.stubEnv("ODIN_QUEUE_DIR", `${temp()}/person`));
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	clean();
});

const repoAt = () => initRepo(`${temp()}/repo`, { odin: true });

/** Sets the clock to `hours`:`minutes` local time on a winter evening. */
const clock = (hours, minutes = 0, day = 23) => {
	const now = new Date(2026, 11, day, hours, minutes);
	vi.useFakeTimers({ now, toFake: ["Date"] });
	return now;
};

const night = (cwd, ...args) => runCli(["night", ...args], { cwd });

/** The JSON envelope of a call: `--get` prints JSON values, a broken call the whole. */
const dataOf = (cwd, ...args) =>
	JSON.parse(night(cwd, ...args, "--get", "data").text);
const broken = (cwd, ...args) => {
	const { text, exitCode } = night(cwd, ...args);
	expect(exitCode).toBe(2);
	return JSON.parse(text).summary;
};

const stateFile = (repo) =>
	join(commonDirOf(repo), "odin", "night", "state.json");

/** Puts `line` on the list as number `n`. */
const listLine = (repo, n, line) => {
	const file = join(dirname(stateFile(repo)), "list", `${n}.json`);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(
		file,
		typeof line === "string"
			? line
			: JSON.stringify({
					at: new Date(2026, 11, 23, 23, 14).toISOString(),
					folder: repo,
					place: repo,
					branch: "main",
					commit: git(repo, "rev-parse", "HEAD"),
					unsure: null,
					kind: "git push",
					command: "git push origin main",
					...line,
				}),
	);
	return file;
};

const commit = (repo, message) =>
	git(repo, "commit", "-q", "--allow-empty", "-m", message);

const untilOf = (repo) =>
	new Date(JSON.parse(readFileSync(stateFile(repo), "utf-8")).until);

describe("odin night on, off and alone", () => {
	it(
		"is on until 08:00 of the next morning, in every worktree, and ends by itself",
		() => {
			const repo = repoAt();
			const wt = `${dirname(repo)}/wt`;
			git(repo, "worktree", "add", "-q", "-b", "feat/wt", wt);
			clock(23, 30);
			const { text, exitCode } = night(repo, "on");
			expect(exitCode).toBe(0);
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 24, 8, 0));
			expect(text).toMatch(/^The night is on until 08:00/);
			// Until when, what moves (nothing here), and where the rest is.
			expect(text.trimEnd().split("\n")).toHaveLength(3);
			expect(text.trimEnd()).toMatch(
				/must not go to sleep.*odin night --help$/,
			);
			expect(night(wt).text).toMatch(/^The night is on until 08:00/);
			clock(7, 59, 24);
			expect(dataOf(repo).state).toBe("on");
			clock(8, 0, 24);
			expect(dataOf(repo)).toMatchObject({ state: "off", until: null });
			expect(night(repo).text).toMatch(/^The night is off\./);
		},
		TIMEOUT,
	);

	it(
		"after midnight ends on the same morning",
		() => {
			const repo = repoAt();
			clock(1, 15);
			night(repo, "on");
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 23, 8, 0));
		},
		TIMEOUT,
	);

	it(
		"never lasts more than 12 hours: the default is cut and says so, a given time is refused",
		() => {
			const repo = repoAt();
			clock(18, 0);
			const { text } = night(repo, "on");
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 24, 6, 0));
			expect(text).toMatch(/^The night is on until 06:00/);
			expect(text).toContain("12 hours is the longest");
			expect(broken(repo, "on", "--until", "06:01")).toContain("06:00");
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 24, 6, 0));
			night(repo, "on", "--until", "05:30");
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 24, 5, 30));
		},
		TIMEOUT,
	);

	it(
		"on and off repair a file that became a folder, but never delete one that holds something",
		() => {
			clock(23);
			for (const name of ["state.json", "offer.json"])
				for (const repair of name === "state.json" ? ["off", "on"] : ["off"]) {
					const repo = repoAt();
					const folder = join(dirname(stateFile(repo)), name);
					mkdirSync(folder, { recursive: true });
					expect(night(repo).exitCode).toBe(1);
					writeFileSync(join(folder, "notes.txt"), "keep");
					const said = broken(repo, repair);
					expect(said).toContain(name);
					expect(said).toContain("holds something");
					expect(readFileSync(join(folder, "notes.txt"), "utf-8")).toBe("keep");
					rmSync(join(folder, "notes.txt"));
					expect(night(repo, repair).exitCode).toBe(0);
					expect(night(repo).exitCode).toBe(0);
				}
		},
		TIMEOUT,
	);

	it(
		"in a submodule, says that the night of the repository around it counts",
		() => {
			const repo = repoAt();
			const lib = initRepo(`${temp()}/lib`);
			git(
				repo,
				...["-c", "protocol.file.allow=always", "submodule", "add", "-q"],
				...[lib, "sub"],
			);
			const sub = `${repo}/sub`;
			clock(23);
			expect(night(sub).text).toBe("The night is off.\n");
			night(repo, "on");
			listLine(repo, 1, {});
			const around = `The repository around this submodule, ${repo}, has its night on until 08:00, which counts here too. Its list is kept there.\n`;
			for (const args of [[], ["list"]])
				expect(night(sub, ...args).text).toContain(around);
			const { lines } = status(sub).envelope.data;
			expect(lines[0]).toBe(
				`night: on until 08:00 in the repository around, ${repo}`,
			);
			expect(night(repo).text).not.toContain("around");
		},
		TIMEOUT,
	);

	it(
		"off ends it at once, and is fine when it is off already",
		() => {
			const repo = repoAt();
			clock(23);
			night(repo, "on");
			expect(night(repo, "off")).toMatchObject({ exitCode: 0 });
			expect(existsSync(stateFile(repo))).toBe(false);
			expect(night(repo, "off").text).toContain("off already");
		},
		TIMEOUT,
	);

	it(
		"names an unreadable state file, counts it as off, and off or on repairs it",
		() => {
			const repo = repoAt();
			clock(23);
			night(repo, "on");
			for (const repair of ["off", "on"]) {
				writeFileSync(stateFile(repo), "{");
				const { text, exitCode } = night(repo);
				expect(exitCode).toBe(1);
				expect(text).toContain("counts as off");
				expect(text).toContain("state.json");
				expect(night(repo, repair).exitCode).toBe(0);
				expect(night(repo).exitCode).toBe(0);
			}
		},
		TIMEOUT,
	);

	it(
		"--help says what the night does not cover, and where its list is",
		() => {
			const { text } = night(repoAt(), "--help");
			expect(text).toContain("odin night list");
			expect(text).toContain("odin night off");
			expect(text).toContain("Without --cross no second model is asked");
			expect(text).toContain("Claude Code's own permission prompts");
			expect(text).toContain("bare repository");
			expect(text).not.toContain("no window waits");
		},
		TIMEOUT,
	);

	it(
		"introduces the night in --help, and does not repeat it each evening",
		() => {
			clock(23);
			const intro = [
				"Goes on alone: code, tests, reviews",
				"Waits for the morning: pushes",
				"Never: accepts a slice",
				"it is no lock",
				"ends by itself at 08:00",
				"and other GitHub actions, sends to another model, and Claude's questions",
				"Claude Code's own permission prompts can still stop a window",
			];
			const on = night(repoAt(), "on").text;
			const { text } = night(repoAt(), "--help");
			for (const part of intro) {
				expect.soft(on).not.toContain(part);
				expect.soft(text).toContain(part);
			}
		},
		TIMEOUT,
	);

	it(
		"lets sessions send to a second model only with --cross, for that night alone, and says which",
		() => {
			const repo = repoAt();
			clock(23);
			expect(night(repo, "on").text).not.toContain("second model");
			expect(dataOf(repo).cross).toBe(false);
			const { text } = night(repo, "on", "--cross");
			expect(text).toContain("may send to the second model tonight");
			expect(dataOf(repo).cross).toBe(true);
			night(repo, "off");
			expect(dataOf(repo).cross).toBe(false);
			expect(broken(repo, "off", "--cross")).toContain("--cross");
			night(repo, "on");
			expect(dataOf(repo).cross).toBe(false);
			// A session that odin run started cannot let itself.
			vi.stubEnv("ODIN_RUN", "1");
			for (const args of [["on", "--cross"], ["off"]])
				expect(broken(repo, ...args)).toContain("the developer does");
			expect(dataOf(repo)).toMatchObject({ state: "on", cross: false });
		},
		TIMEOUT,
	);

	it(
		"--from starts it later, by the computer's clock, on either side of midnight",
		() => {
			for (const [now, args, from, until] of [
				[
					[21, 0],
					["--from", "23:00"],
					[23, 23, 0],
					[24, 8, 0],
				],
				[
					[21, 0],
					["--from", "00:30"],
					[24, 0, 30],
					[24, 8, 0],
				],
				[
					[0, 10],
					["--from", "00:30", "--until", "06:00"],
					[23, 0, 30],
					[23, 6, 0],
				],
				[
					[21, 0],
					["--from", "23:00", "--until", "00:15"],
					[23, 23, 0],
					[24, 0, 15],
				],
			]) {
				const repo = repoAt();
				clock(...now);
				const { text, exitCode } = night(repo, "on", ...args);
				expect(exitCode).toBe(0);
				const hour = args[1];
				expect(text).toMatch(
					new RegExp(
						`^The night starts at ${hour} ${from[0] === 24 ? "tomorrow," : "on"} 2026-12-${from[0]}`,
					),
				);
				const state = JSON.parse(readFileSync(stateFile(repo), "utf-8"));
				expect(new Date(state.from)).toEqual(new Date(2026, 11, ...from));
				expect(new Date(state.until)).toEqual(new Date(2026, 11, ...until));
				expect(dataOf(repo).state).toBe("planned");
				expect(night(repo).text).toMatch(/^The night starts at /);
				clock(from[1], from[2], from[0]);
				expect(dataOf(repo).state).toBe("on");
				clock(until[1], until[2], until[0]);
				expect(dataOf(repo).state).toBe("off");
			}
		},
		TIMEOUT,
	);

	it(
		"--from never lasts over 12 hours either, and never ends a night that is on",
		() => {
			const repo = repoAt();
			clock(15);
			expect(
				broken(repo, "on", "--from", "18:00", "--until", "07:00"),
			).toContain("06:00");
			night(repo, "on", "--from", "18:00");
			expect(untilOf(repo)).toEqual(new Date(2026, 11, 24, 6, 0));
			clock(18, 1);
			expect(broken(repo, "on", "--from", "23:00")).toContain("on already");
			expect(dataOf(repo).state).toBe("on");
		},
		TIMEOUT,
	);

	it(
		"--from with this minute, or one up to 10 minutes past, starts now",
		() => {
			for (const [now, from] of [
				[[23, 0], "23:00"],
				[[23, 10], "23:00"],
				[[0, 5], "23:55"],
			]) {
				const repo = repoAt();
				clock(...now);
				expect(night(repo, "on", "--from", from).text).toMatch(
					/^The night is on until 08:00/,
				);
			}
			const repo = repoAt();
			clock(23, 11);
			expect(night(repo, "on", "--from", "23:00").text).toMatch(
				/^The night starts at 23:00 tomorrow, 2026-12-24,? /,
			);
		},
		TIMEOUT,
	);

	it(
		"a clock set back shows a night that starts later, not one that is off",
		() => {
			const repo = repoAt();
			clock(23, 30);
			night(repo, "on");
			clock(22, 30);
			expect(night(repo).text).toMatch(/^The night starts at 23:30 on /);
			clock(23, 31);
			expect(dataOf(repo).state).toBe("on");
		},
		TIMEOUT,
	);

	it(
		"refuses a call it cannot read, and a folder in no repository",
		() => {
			const repo = repoAt();
			clock(23);
			for (const args of [
				["tomorrow"],
				["on", "off"],
				["on", "--from", "25:00"],
				["off", "--from", "23:00"],
				["on", "--until", "8"],
				["on", "--until", "24:00"],
				["on", "--until", "08:60"],
				["off", "--until", "08:00"],
				["on", "--clear", "all"],
				["list", "--clear", "x"],
				["list", "--clear", "0"],
			])
				expect.soft(night(repo, ...args).exitCode, args.join(" ")).toBe(2);
			expect(existsSync(stateFile(repo))).toBe(false);
			expect(broken(temp(), "on")).toContain("not a git repository");
		},
		TIMEOUT,
	);
});

describe("odin night list", () => {
	it(
		"prints the numbered lines in plain words, runs nothing, and fits its schema",
		() => {
			const repo = repoAt();
			expect(night(repo, "list")).toEqual({
				text: "Nothing is postponed.\n",
				exitCode: 0,
			});
			listLine(repo, 2, {
				command: "git push\n--force \u001b[31m\u202e\u2066x",
			});
			listLine(repo, 10, { kind: "gh pr create", command: "gh pr create" });
			const { text, exitCode } = night(repo, "list");
			expect(exitCode).toBe(0);
			expect(text).toMatch(/^2 actions wait for you\. Nothing here runs/);
			expect(text).toContain("#2  2026-12-23 23:14  git push\n");
			expect(text).toContain(`folder: ${repo}\n`);
			expect(text).toContain("command: git push --force [31mx\n");
			expect(text).toMatch(/checked out: main at [0-9a-f]{7}\n/);
			expect(text.indexOf("#2 ")).toBeLessThan(text.indexOf("#10 "));
			expect(text).not.toContain("NOTE");
			const schema = JSON.parse(night(repo, "--schema").text);
			for (const args of [[], ["list"], ["list", "--clear", "2"]])
				expect(
					validate(dataOf(repo, ...args), schema.oneOf[0].properties.data),
				).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"marks a branch that moved, one that lost the commit, one that is gone, and a folder that is gone",
		() => {
			const repo = repoAt();
			for (const branch of ["moved", "rebased", "gone"]) {
				git(repo, "switch", "-q", "-c", branch, "main");
				commit(repo, `${branch} one`);
				listLine(repo, ["moved", "rebased", "gone"].indexOf(branch) + 1, {
					branch,
					commit: git(repo, "rev-parse", "HEAD"),
				});
			}
			listLine(repo, 4, { place: `${repo}/nowhere` });
			listLine(repo, 5, {
				branch: "moved",
				unsure: "the command may be about another branch",
			});
			git(repo, "switch", "-q", "moved");
			commit(repo, "moved two");
			git(repo, "switch", "-q", "rebased");
			git(repo, "reset", "-q", "--hard", "main");
			git(repo, "branch", "-q", "-D", "gone");
			const notes = dataOf(repo, "list").items.map((item) => item.note);
			expect(notes).toEqual([
				expect.stringMatching(/^the branch has moved since: it is at \w{7}/),
				expect.stringMatching(/^the commit is no longer on the branch/),
				"the branch is gone",
				"not checked: the folder is gone",
				"not checked: the command may be about another branch",
			]);
			expect(night(repo, "list").text).toContain("NOTE: the branch is gone\n");
		},
		TIMEOUT,
	);

	it(
		"names a line it cannot read, never leaves it out",
		() => {
			const repo = repoAt();
			listLine(repo, 1, '{"at": \u001b[31mSECRET');
			listLine(repo, 2, {});
			const { text, exitCode } = night(repo, "list");
			expect(exitCode).toBe(1);
			expect(text).toMatch(/^2 actions wait/);
			expect(text).toMatch(/#1 {2}cannot be read \(.*1\.json/);
			expect(text).not.toMatch(/SECRET|\u001b/);
		},
		TIMEOUT,
	);

	it(
		"names an unreadable state file above the list",
		() => {
			const repo = repoAt();
			listLine(repo, 1, {});
			writeFileSync(stateFile(repo), "{");
			const { text, exitCode } = night(repo, "list");
			expect(exitCode).toBe(1);
			expect(text).toMatch(/^The night counts as off: .*state\.json/);
			expect(text).toContain("#1  ");
		},
		TIMEOUT,
	);

	it(
		"asks git once for each branch, and not at all for the lines it clears",
		() => {
			const repo = repoAt();
			const old = git(repo, "rev-parse", "HEAD");
			commit(repo, "two");
			for (let n = 1; n <= 30; n++)
				listLine(repo, n, { command: `git push ${n}`, commit: old });
			const trace = join(dirname(repo), "trace");
			const gitCalls = (...args) => {
				writeFileSync(trace, "");
				vi.stubEnv("GIT_TRACE", trace);
				night(repo, "list", ...args);
				vi.unstubAllEnvs();
				const text = readFileSync(trace, "utf-8");
				return text.match(/built-in: git /g)?.length ?? 0;
			};
			// The repository's top, the branch, and whether it holds the commit.
			expect(gitCalls()).toBe(3);
			expect(gitCalls("--clear", "all")).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"--clear removes one line or all, keeps the numbers of the others, and refuses a missing one",
		() => {
			const repo = repoAt();
			const files = [1, 2, 3].map((n) => listLine(repo, n, {}));
			expect(night(repo, "list", "--clear", "2").exitCode).toBe(0);
			expect(files.map(existsSync)).toEqual([true, false, true]);
			expect(dataOf(repo, "list").items.map((item) => item.n)).toEqual([1, 3]);
			expect(broken(repo, "list", "--clear", "2")).toContain("no line #2");
			expect(night(repo, "list", "--clear", "all").exitCode).toBe(0);
			expect(files.map(existsSync)).toEqual([false, false, false]);
			expect(night(repo, "list", "--clear", "all").exitCode).toBe(0);
		},
		TIMEOUT,
	);
});

describe("the night in odin status", () => {
	const nightLines = (repo) => {
		const { envelope } = status(repo);
		const schema = JSON.parse(runCli(["status", "--schema"], {}).text);
		expect(validate(envelope, schema)).toEqual([]);
		return envelope.data.lines.filter((line) => line.startsWith("night: "));
	};

	it(
		"says until when and how many, then what is left on the list, else nothing",
		() => {
			const repo = repoAt();
			clock(23);
			expect(nightLines(repo)).toEqual([]);
			night(repo, "on");
			expect(nightLines(repo)).toEqual([
				"night: on until 08:00, 0 postponed (odin night list)",
			]);
			listLine(repo, 1, {});
			expect(nightLines(repo)).toEqual([
				"night: on until 08:00, 1 postponed (odin night list)",
			]);
			night(repo, "off");
			expect(nightLines(repo)).toEqual([
				"night: off, 1 postponed (odin night list)",
			]);
			night(repo, "list", "--clear", "all");
			expect(nightLines(repo)).toEqual([]);
			night(repo, "on", "--from", "23:30");
			expect(nightLines(repo)).toEqual([
				"night: starts at 23:30, until 08:00, 0 postponed (odin night list)",
			]);
		},
		TIMEOUT,
	);

	it(
		"names an unreadable state file and an unreadable list",
		() => {
			const repo = repoAt();
			clock(23);
			night(repo, "on");
			writeFileSync(stateFile(repo), "{");
			expect(nightLines(repo)).toEqual([
				expect.stringMatching(/^night: counts as off: .*state\.json/),
			]);
			night(repo, "off");
			writeFileSync(join(dirname(stateFile(repo)), "list"), "in the way");
			expect(nightLines(repo)).toEqual([
				expect.stringMatching(/^night: off, its list cannot be read \(/),
			]);
		},
		TIMEOUT,
	);
});
