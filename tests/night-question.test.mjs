// tests/night-question.test.mjs: hooks/night-question.mjs, which denies the panel of
// AskUserQuestion while the night is on and puts the question on the night's list, and how
// `odin night list` shows it. Each test has its own repository and asks the real hook.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { stateText } from "../skills/_shared/night.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { next } from "./helpers/next-fixtures.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const HOUR = 60 * 60 * 1000;
const hookFile = (name) =>
	fileURLToPath(new URL(`../hooks/${name}.mjs`, import.meta.url));
const HOOK = hookFile("night-question");
const CYCLE_HOOK = hookFile("record-cycle-event");
const { temp, clean } = temps("odin-night-question-");
afterEach(clean);

const nightDir = (repo) => join(commonDirOf(repo), "odin", "night");

/** A repository on `main` whose night is on for two hours, unless `night` is false. */
const repoAt = ({ night = true } = {}) => {
	const repo = initRepo(`${temp()}/repo`);
	mkdirSync(nightDir(repo), { recursive: true });
	const at = (hours) => new Date(Date.now() + hours * HOUR);
	if (night)
		writeFileSync(join(nightDir(repo), "state.json"), stateText(at(-1), at(2)));
	return repo;
};

const QUESTION = {
	question: "Which store keeps the sessions?",
	header: "Store",
	multiSelect: false,
	options: [
		{ label: "A table (Recommended)", description: "One more migration" },
		{ label: "A file", description: "No migration" },
	],
};

const ask = (repo, { questions = [QUESTION], tool, env = {} } = {}) => {
	const { ODIN_RUN: _, ...own } = process.env;
	const { status, stdout } = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
			hook_event_name: "PreToolUse",
			tool_name: tool ?? "AskUserQuestion",
			tool_input: { questions },
			cwd: repo,
		}),
		encoding: "utf-8",
		env: { ...own, ...env },
	});
	expect(status).toBe(0);
	return stdout === "" ? null : JSON.parse(stdout).hookSpecificOutput;
};

const lines = (repo) =>
	readdirSync(join(nightDir(repo), "list")).map((name) =>
		JSON.parse(readFileSync(join(nightDir(repo), "list", name), "utf-8")),
	);

const list = (repo) => runCli(["night", "list"], { cwd: repo });

describe("a question while the night is on", () => {
	it(
		"is denied as policy, waits on the list once, and is never decided",
		() => {
			const repo = repoAt();
			const denied = ask(repo);
			expect(denied).toMatchObject({
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
			});
			const { permissionDecisionReason: reason } = denied;
			expect(reason).toMatch(
				/^\[odin-hook\] The night is on until \d\d:\d\d, so the developer cannot answer now\. This is policy, not a failure\./,
			);
			for (const part of [
				"The question waits on the developer's list as #1 (odin night list).",
				"Do not decide it yourself, and do not ask it another way.",
				"An approval, an acceptance or a waiver is only ever the developer's.",
				"Go on with work that does not depend on it, or end the turn.",
			])
				expect(reason).toContain(part);
			expect(ask(repo).permissionDecisionReason).toContain("as #1 ");
			expect(lines(repo)).toHaveLength(1);
			expect(lines(repo)[0]).toMatchObject({
				folder: repo,
				branch: "main",
				kind: "question",
			});
			// The input of AskUserQuestion, so that it can be asked again.
			expect(lines(repo)[0].unsure).toBeNull();
			expect(list(repo).text).not.toContain("NOTE");
			expect(JSON.parse(lines(repo)[0].command)).toEqual({
				questions: [QUESTION],
			});
		},
		TIMEOUT,
	);

	it(
		"names the command that goes on alone, with the worktree of the window",
		() => {
			const repo = repoAt();
			git(repo, "commit", "-q", "--allow-empty", "-m", "x");
			const linked = `${repo}-wt`;
			git(repo, "worktree", "add", "-q", linked);
			expect(ask(linked).permissionDecisionReason).toContain(
				`odin run in ${linked}`,
			);
			expect(ask(repo).permissionDecisionReason).toContain(
				'odin run --worktree="<path>"',
			);
		},
		TIMEOUT,
	);

	it(
		"is stored without its secrets, and a long text is cut",
		() => {
			const repo = repoAt();
			const token = `ghp_${"a1B2".repeat(10)}`;
			ask(repo, {
				questions: [
					{
						...QUESTION,
						question: `Use ${token} now?`,
						options: [
							{ label: "Yes", description: "x".repeat(5_000) },
							{ label: "No", description: `not ${token}`, preview: "secret" },
						],
					},
				],
			});
			const [{ command }] = lines(repo);
			const [stored] = JSON.parse(command).questions;
			expect(stored.question).toBe("Use [redacted: github-token] now?");
			expect(stored.options[1]).toEqual({
				label: "No",
				description: "not [redacted: github-token]",
			});
			expect(stored.options[0].description.length).toBeLessThan(1_100);
			expect(command).not.toContain("a1B2");
			expect(list(repo).text).toContain(
				"NOTE: not kept whole: a long text was cut, a preview was left out\n",
			);
		},
		TIMEOUT,
	);

	it(
		"still denies when the list cannot be written, and says so",
		() => {
			const repo = repoAt();
			writeFileSync(join(nightDir(repo), "list"), "in the way");
			const { permissionDecision, permissionDecisionReason } = ask(repo);
			expect(permissionDecision).toBe("deny");
			expect(permissionDecisionReason).toContain("could NOT be put");
			expect(permissionDecisionReason).toContain(
				"name it in your last message",
			);
		},
		TIMEOUT,
	);

	it(
		"is asked as always with the night off or unreadable, for another tool, and in odin run",
		() => {
			expect(ask(repoAt({ night: false }))).toBeNull();
			const repo = repoAt();
			expect(ask(repo, { tool: "Read" })).toBeNull();
			expect(ask(repo, { env: { ODIN_RUN: "1" } })).toBeNull();
			writeFileSync(join(nightDir(repo), "state.json"), "{");
			expect(ask(repo)).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"leaves no open question behind: nothing waits for a panel that never opened",
		() => {
			const { ODIN_RUN: _, ...own } = process.env;
			const record = (cwd, env = {}) =>
				spawnSync(process.execPath, [CYCLE_HOOK], {
					input: JSON.stringify({
						hook_event_name: "PreToolUse",
						tool_name: "AskUserQuestion",
						tool_use_id: "ask-1",
						session_id: "s1",
						tool_input: { questions: [QUESTION] },
						cwd,
					}),
					encoding: "utf-8",
					env: { ...own, ...env },
				});
			const markers = (repo) => {
				const dir = join(commonDirOf(repo), "odin", "asks");
				return existsSync(dir) ? readdirSync(dir) : [];
			};
			const stateAt = (repo) => next(repo).envelope.data.state;

			const repo = repoAt();
			expect(record(repo)).toMatchObject({ status: 0, stdout: "" });
			expect(markers(repo)).toEqual([]);
			expect(stateAt(repo)).not.toBe("question-open");
			// A session of odin run is not denied, and by day a panel does open.
			record(repo, { ODIN_RUN: "1" });
			expect(markers(repo)).toEqual(["ask-1.json"]);
			const day = repoAt({ night: false });
			record(day);
			expect(markers(day)).toEqual(["ask-1.json"]);
			expect(stateAt(day)).toBe("question-open");

			const around = repoAt();
			const lib = initRepo(`${temp()}/lib`);
			git(
				around,
				...["-c", "protocol.file.allow=always", "submodule", "add", "-q"],
				...[lib, "sub"],
			);
			expect(ask(`${around}/sub`)?.permissionDecision).toBe("deny");
			expect(record(`${around}/sub`)).toMatchObject({ status: 0, stdout: "" });
			expect(markers(`${around}/sub`)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"is shown apart from the actions, with its options, and named when it is damaged",
		() => {
			const repo = repoAt();
			ask(repo);
			const file = join(nightDir(repo), "list", "1.json");
			const line = JSON.parse(readFileSync(file, "utf-8"));
			writeFileSync(
				join(nightDir(repo), "list", "2.json"),
				JSON.stringify({ ...line, kind: "git push", command: "git push" }),
			);
			const { text, exitCode } = list(repo);
			expect(exitCode).toBe(0);
			expect(text).toMatch(/^1 action waits for you\./);
			expect(text).toContain("1 question waits for you. ");
			expect(text.indexOf("#2 ")).toBeLessThan(text.indexOf("1 question"));
			expect(text.indexOf("1 question")).toBeLessThan(text.indexOf("#1 "));
			expect(text).toContain("Store: Which store keeps the sessions?\n");
			expect(text).toContain("- A table (Recommended): One more migration\n");
			rmSync(join(nightDir(repo), "list", "2.json"));
			expect(list(repo).text).toMatch(/^1 question waits for you\./);
			writeFileSync(file, JSON.stringify({ ...line, command: "{ SECRET" }));
			const damaged = list(repo);
			expect(damaged.exitCode).toBe(1);
			expect(damaged.text).toMatch(/#1 {2}cannot be read/);
			expect(damaged.text).not.toContain("SECRET");
		},
		TIMEOUT,
	);
});
