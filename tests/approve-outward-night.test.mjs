// tests/approve-outward-night.test.mjs: the outward-action approval hook
// (hooks/approve-outward-actions.mjs) while `odin night` is on: every question becomes a
// denial, and only an action that leaves this computer gets a line on the list. Each test
// has its own repository and home folder, and asks the real hook process.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { runHook } from "./helpers/outward-hook.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const HOUR = 60 * 60 * 1000;
const { temp, clean } = temps("odin-night-hook-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const nightDir = (repo) => join(commonDirOf(repo), "odin", "night");

const writeState = (repo, text) => {
	mkdirSync(nightDir(repo), { recursive: true });
	writeFileSync(join(nightDir(repo), "state.json"), text);
};

const inHours = (n) => new Date(Date.now() + n * HOUR).toISOString();

/** The state of a night that began an hour ago and ends in `hours`. */
const stateFor = (hours, version = 1) =>
	JSON.stringify({ version, from: inHours(-1), until: inHours(hours) });

const nightFor = (repo, hours) => writeState(repo, stateFor(hours));

/** An odin repository on the approved branch `feat/ok`, with its own home folder; the
    night is on for two hours unless `night` says otherwise. */
const world = ({ night = 2 } = {}) => {
	const dir = temp();
	const home = `${dir}/home`;
	mkdirSync(home);
	const repo = initRepo(`${dir}/repo`, { odin: true });
	git(repo, "switch", "-q", "-c", "feat/ok");
	git(repo, "config", "branch.feat/ok.odinApproved", "true");
	if (night !== null) nightFor(repo, night);
	return { dir, home, repo };
};

/** What the hook answers to `event` in `w`: null when it says nothing. */
const answer = (w, event, env = {}) => {
	const { ODIN_RUN: _, ...own } = process.env;
	const { status, stdout } = runHook(JSON.stringify(event), [], {
		env: { ...own, HOME: w.home, USERPROFILE: w.home, ...env },
	});
	expect(status).toBe(0);
	if (stdout === "") return null;
	const { permissionDecision, permissionDecisionReason } =
		JSON.parse(stdout).hookSpecificOutput;
	return { decision: permissionDecision, reason: permissionDecisionReason };
};

const bash = (w, command, { cwd = w.repo, env } = {}) =>
	answer(w, { tool_name: "Bash", tool_input: { command }, cwd }, env);

const listDir = (repo) => join(nightDir(repo), "list");

/** The lines on the list of `repo`, by number. */
const listed = (repo) => {
	let names = [];
	try {
		names = readdirSync(listDir(repo)).sort(
			(a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
		);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	return names
		.filter((name) => name.endsWith(".json"))
		.map((name) =>
			JSON.parse(readFileSync(join(listDir(repo), name), "utf-8")),
		);
};

describe("the night is on: what leaves this computer", () => {
	it(
		"denies a push with the policy, its number and what to do now, and lists it once",
		() => {
			const w = world();
			const first = bash(w, "git push origin feat/ok");
			expect(first.decision).toBe("deny");
			expect(first.reason).toMatch(
				/^\[odin-hook\] outward action: git push\. The night is on until \d\d:\d\d, so this is postponed\./,
			);
			for (const part of [
				"This is policy, not a failure.",
				"It is on the developer's list as #1 (odin night list).",
				"Nothing of this command ran: if it also held local steps, run those on their own.",
				"Do not retry it, change its flags or use another tool for it.",
				"Go on with local work on the approved branch, or end the turn.",
			])
				expect(first.reason).toContain(part);
			expect(bash(w, "git push origin feat/ok").reason).toContain("as #1 ");
			expect(listed(w.repo)).toEqual([
				{
					at: expect.stringMatching(/^\d{4}-.*Z$/),
					folder: w.repo,
					place: w.repo,
					branch: "feat/ok",
					commit: git(w.repo, "rev-parse", "HEAD"),
					unsure: null,
					kind: "git push",
					command: "git push origin feat/ok",
				},
			]);
		},
		TIMEOUT,
	);

	it(
		"gives another command, another branch and another folder their own numbers",
		() => {
			const w = world();
			mkdirSync(`${w.repo}/sub`);
			expect(bash(w, "git push").reason).toContain("as #1 ");
			expect(bash(w, "git push --tags").reason).toContain("as #2 ");
			expect(bash(w, "git push", { cwd: `${w.repo}/sub` }).reason).toContain(
				"as #3 ",
			);
			git(w.repo, "switch", "-q", "-c", "feat/two");
			expect(bash(w, "git push").reason).toContain("as #4 ");
			expect(bash(w, "git push").reason).toContain("as #4 ");
			expect(listed(w.repo)).toHaveLength(4);
		},
		TIMEOUT,
	);

	it(
		"lists every kind of outward action, GitHub's MCP tools with their input",
		() => {
			const w = world();
			const commands = [
				["gh pr create --fill", "gh pr create"],
				["gh pr merge 3", "gh pr merge"],
				["gh release create v1", "gh release create"],
				["gh issue create -t x", "gh issue create"],
				["odin map publish m --apply", "odin map publish --apply"],
				["odin evidence --post", "odin evidence --post"],
				["odin cross run p", "odin cross run"],
			];
			for (const [command] of commands)
				expect.soft(bash(w, command).decision, command).toBe("deny");
			const tool = "mcp__github__create_issue";
			for (const title of ["one", "two"])
				answer(w, {
					tool_name: tool,
					tool_input: { title },
					cwd: w.repo,
				});
			expect(listed(w.repo).map((l) => [l.command, l.kind])).toEqual([
				...commands,
				[`${tool} {"title":"one"}`, `GitHub MCP tool ${tool}`],
				[`${tool} {"title":"two"}`, `GitHub MCP tool ${tool}`],
			]);
		},
		TIMEOUT,
	);

	it(
		"holds in every worktree, and lists the branch of the folder the command acts in",
		() => {
			const w = world();
			const wt = `${w.dir}/wt`;
			git(w.repo, "worktree", "add", "-q", "-b", "feat/wt", wt);
			for (const [command, cwd] of [
				["git push", wt],
				[`git -C ${wt} push`, w.repo],
				[`cd ${wt} && gh pr create --fill`, w.repo],
				[`cd ${wt} && git push && cd ${w.repo}`, w.repo],
			]) {
				expect.soft(bash(w, command, { cwd }).decision, command).toBe("deny");
				expect
					.soft(listed(w.repo).at(-1), command)
					.toMatchObject({ folder: cwd, place: wt, branch: "feat/wt" });
			}
		},
		TIMEOUT,
	);

	it(
		"keeps no branch when it cannot tell the one folder the command acts in",
		() => {
			const w = world();
			const other = initRepo(`${w.dir}/other`);
			for (const [command, unsure] of [
				['cd "$X" && git push', /could not tell which folder/],
				[`git -C ${w.repo} push && git -C ${other} push`, /several folders/],
				[
					`cd ${other} && git push; cd ${w.repo} && gh pr create --fill`,
					/several folders/,
				],
			]) {
				expect.soft(bash(w, command).decision, command).toBe("deny");
				expect.soft(listed(w.repo).at(-1), command).toMatchObject({
					place: null,
					branch: null,
					commit: null,
					unsure: expect.stringMatching(unsure),
				});
			}
		},
		TIMEOUT,
	);

	it(
		"says when the command may name a branch other than the one checked out",
		() => {
			const w = world();
			const unsureOf = () => listed(w.repo).at(-1);
			for (const command of [
				"git push --all",
				"git push --mirror backup",
				"git push origin --all 2>&1 | tail -3",
			]) {
				bash(w, command);
				expect.soft(unsureOf(), command).toMatchObject({
					command,
					unsure: "the command pushes other branches too",
				});
			}
			for (const command of [
				"git push origin other",
				"git push -u origin feat/ok other",
				"git push origin other:feat/ok 2>&1 | tail -3",
				"gh pr create --head other --fill",
				"gh pr create -H other --fill",
			]) {
				bash(w, command);
				expect.soft(unsureOf(), command).toMatchObject({
					command,
					branch: "feat/ok",
					unsure: "the command may be about another branch",
				});
			}
			for (const command of [
				"git push 2>&1 | tail -3",
				"git push -u origin feat/ok",
				"git push origin HEAD:other",
				'git push origin "feat/ok"',
				"gh pr create --fill",
			]) {
				bash(w, command);
				expect.soft(unsureOf(), command).toMatchObject({
					command,
					unsure: null,
				});
			}
			answer(w, {
				tool_name: "mcp__github__create_pull_request",
				tool_input: { head: "other", title: "t" },
				cwd: w.repo,
			});
			expect(unsureOf().unsure).toContain("another branch");
			answer(w, {
				tool_name: "mcp__github__push_files",
				tool_input: { branch: "other" },
				cwd: w.repo,
			});
			expect(unsureOf()).toMatchObject({
				unsure: "the command may be about another branch",
			});
			for (const command of [
				"git checkout other && git push",
				"git switch other; git push",
				"GIT_DIR=x/.git git push",
				"GIT_WORK_TREE=x git push",
			]) {
				bash(w, command);
				expect.soft(unsureOf(), command).toMatchObject({
					command,
					unsure: expect.any(String),
				});
			}
		},
		TIMEOUT,
	);

	it(
		"finds the outward action behind a local one, and lists the command by it",
		() => {
			const w = world();
			git(w.repo, "branch", "other");
			for (const [command, kind] of [
				["git branch -D other && git push", "git push"],
				["git worktree add ../q && gh issue create -t x", "gh issue create"],
				['bash -c "git branch -D other && git push"', "git push"],
				[
					"git branch -D other; git push; gh pr create",
					"git push, gh pr create",
				],
			])
				for (const env of [{}, { ODIN_RUN: "1" }]) {
					const got = bash(w, command, { env });
					expect.soft(got?.decision, command).toBe("deny");
					expect.soft(got?.reason, command).toContain(`action: ${kind}. `);
					expect.soft(got?.reason, command).toMatch(/as #\d/);
					expect.soft(listed(w.repo).at(-1), command).toMatchObject({
						command,
						kind,
						place: w.repo,
					});
				}
			expect(listed(w.repo)).toHaveLength(4);
		},
		TIMEOUT,
	);

	it(
		"gives the same action of an earlier night a new line, and leaves the old one",
		() => {
			const w = world();
			bash(w, "git push");
			const file = join(listDir(w.repo), "1.json");
			const old = JSON.stringify({ ...listed(w.repo)[0], at: inHours(-24) });
			writeFileSync(file, old);
			for (let i = 0; i < 2; i++)
				expect(bash(w, "git push").reason).toContain("as #2 ");
			expect(readFileSync(file, "utf-8")).toBe(old);
		},
		TIMEOUT,
	);

	it(
		"never uses a number twice, also when the last line or all of them were cleared",
		() => {
			const w = world();
			const clear = (n) =>
				runCli(["night", "list", "--clear", n], { cwd: w.repo }).exitCode;
			bash(w, "git push 1");
			bash(w, "git push 2");
			expect(clear("2")).toBe(0);
			expect(bash(w, "git push 3").reason).toContain("as #3 ");
			expect(clear("2")).toBe(2);
			expect(clear("all")).toBe(0);
			expect(bash(w, "git push 4").reason).toContain("as #4 ");
		},
		TIMEOUT,
	);

	it(
		"holds in a submodule of the repository, in a window and in a session of odin run",
		() => {
			const w = world();
			const lib = initRepo(`${w.dir}/lib`);
			git(
				w.repo,
				...["-c", "protocol.file.allow=always", "submodule", "add", "-q"],
				...[lib, "sub"],
			);
			for (const env of [{}, { ODIN_RUN: "1" }]) {
				const got = bash(w, "git push", { cwd: `${w.repo}/sub`, env });
				expect(got?.decision).toBe("deny");
				expect(got?.reason).toContain("as #1 ");
			}
			expect(listed(w.repo)).toMatchObject([
				{ place: `${w.repo}/sub`, branch: "main" },
			]);
		},
		TIMEOUT,
	);

	it(
		"never stores a token: its word is redacted, and a private key hides the whole command",
		() => {
			const w = world();
			const token = `ghp_${"a1B2".repeat(10)}`;
			bash(w, `git push https://x:${token}@example.invalid/r.git feat/ok`);
			const key = `-----BEGIN ${"PRIVATE"} KEY-----`;
			bash(w, `gh gist create -d "${key}\nMIIEsecretbody"`);
			answer(w, {
				tool_name: "mcp__github__create_issue",
				tool_input: { body: `a\n${token}` },
				cwd: w.repo,
			});
			const lines = listed(w.repo);
			expect(lines.map((l) => l.command)).toEqual([
				"git push [redacted: github-token] feat/ok",
				"[redacted: private-key]",
				'mcp__github__create_issue {"body":"a\\n[redacted: github-token]"}',
			]);
			expect(JSON.stringify(lines)).not.toMatch(/a1B2|secretbody/);
		},
		TIMEOUT,
	);

	it(
		"still denies when the list cannot be written, and says so",
		() => {
			const w = world();
			writeFileSync(listDir(w.repo), "in the way");
			const { decision, reason } = bash(w, "git push");
			expect(decision).toBe("deny");
			expect(reason).toContain("It could NOT be put on the developer's list (");
			expect(reason).toContain("name it in your last message");
			expect(reason).not.toMatch(/as #\d/);
		},
		TIMEOUT,
	);
});

it(
	"from odin night on to odin night list: the command and the hook read the same files",
	() => {
		const w = world({ night: null });
		// The folder where odin notes that this person has seen the introduction.
		vi.stubEnv("ODIN_QUEUE_DIR", `${w.dir}/person`);
		const night = (...args) => runCli(["night", ...args], { cwd: w.repo });
		const soon = clockOf(new Date(Date.now() + 2 * HOUR));
		expect(night("on", "--until", soon).exitCode).toBe(0);
		expect(bash(w, "git push").reason).toContain(`on until ${soon}, `);
		expect(night("list").text).toContain("command: git push\n");
		night("off");
		expect(bash(w, "git push").decision).toBe("ask");
	},
	TIMEOUT,
);

describe("the night is on: every other question", () => {
	it(
		"is denied with today's reason and what to do instead, and is not listed",
		() => {
			const w = world();
			git(w.repo, "branch", "feat/no");
			const off = initRepo(`${w.dir}/off`, { odin: true });
			nightFor(off, 2);
			for (const [command, cwd, reason, instead] of [
				["git commit -m x", off, "commit off an approved branch: ", "approved"],
				[
					"git switch -c feat/new",
					w.repo,
					"outward action: branch creation",
					"approved",
				],
				[
					`git worktree add ${w.dir}/n`,
					w.repo,
					"outward action: worktree creation",
					"approved",
				],
				[
					"git branch -D feat/no",
					w.repo,
					"outward action: branch deletion",
					"in the morning",
				],
				[
					"echo x > .git/hooks/pre-push",
					w.repo,
					"write into .git: ",
					"in the morning",
				],
				...["gh pr checkout 5", "gh run download 5", "gh repo clone o/r"].map(
					(command) => [
						command,
						w.repo,
						"outward action: gh ",
						"in the morning",
					],
				),
				["gh auth token", w.repo, "secret read: ", "in the morning"],
				["git $CMD", w.repo, "broken input: ", "plain words"],
			]) {
				const got = bash(w, command, { cwd });
				expect.soft(got?.decision, command).toBe("deny");
				expect.soft(got?.reason, command).toContain(`[odin-hook] ${reason}`);
				expect.soft(got?.reason, command).toContain("policy, not a failure");
				expect.soft(got?.reason, command).toContain(instead);
				expect.soft(got?.reason, command).toContain("not on the list");
			}
			expect(listed(w.repo)).toEqual([]);
			expect(listed(off)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a commit after a cd that cannot fail is judged only where it lands, as by day",
		() => {
			const w = world();
			const off = initRepo(`${w.dir}/off`, { odin: true });
			nightFor(off, 2);
			const commit = (to) => `cd "${to}"; git commit -m x`;
			expect(bash(w, commit(w.repo), { cwd: off })).toBeNull();
			const denied = bash(w, commit(off));
			expect(denied.decision).toBe("deny");
			expect(denied.reason).toContain("commit off an approved branch");
			// One that may fail leaves two places, and one of them is not approved.
			const unsure = `cd "${w.repo}/none"; git commit -m x`;
			expect(bash(w, unsure, { cwd: off }).decision).toBe("deny");
			expect(listed(w.repo)).toEqual([]);
			expect(listed(off)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"does not touch what the hook lets pass today",
		() => {
			const w = world();
			for (const command of [
				"git commit -m x",
				"git status",
				"gh pr view 1",
				"odin map publish m",
				"pnpm test",
			])
				expect.soft(bash(w, command), command).toBeNull();
			expect(listed(w.repo)).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("the night is off", () => {
	it(
		"asks as today with no state file, and after its end",
		() => {
			const w = world({ night: null });
			const today = {
				decision: "ask",
				reason: "[odin-hook] outward action: git push",
			};
			expect(bash(w, "git push")).toEqual(today);
			expect(bash(w, "git branch -D zz && git push").reason).toBe(
				"[odin-hook] outward action: branch deletion",
			);
			// A later part that cannot be read takes nothing back.
			expect(bash(w, "git push; git -c alias.x='a \"b' x")).toEqual(today);
			nightFor(w.repo, -0.01);
			expect(bash(w, "git push")).toEqual(today);
			expect(listed(w.repo)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"counts a state file it cannot use as off and names it: broken, without an end, of another version, over 12 hours long",
		() => {
			const w = world({ night: null });
			for (const text of [
				"{",
				"[]",
				'{"version":1,"until":"08:00"}',
				stateFor(2, 2),
				stateFor(11.1),
			]) {
				writeState(w.repo, text);
				const { decision, reason } = bash(w, "git push");
				expect.soft(decision, text).toBe("ask");
				expect
					.soft(reason, text)
					.toMatch(
						/^\[odin-hook\] outward action: git push \(the night counts as off: .*state\.json/,
					);
				expect.soft(bash(w, "git status"), text).toBeNull();
			}
			writeState(w.repo, "{ SECRET \u001b[31m");
			expect(bash(w, "git push").reason).not.toMatch(/SECRET|\p{Cc}/u);
		},
		TIMEOUT,
	);
});

describe("in a session of odin run", () => {
	it(
		"denies and lists only what leaves this computer, never a commit",
		() => {
			const w = world();
			const env = { ODIN_RUN: "1" };
			expect(bash(w, "git push", { env }).decision).toBe("deny");
			git(w.repo, "switch", "-q", "main");
			for (const command of [
				"git commit -m x",
				"git switch -c feat/new",
				"git worktree add ../n",
				"gh pr checkout 5",
				"echo x > .git/hooks/pre-push",
			])
				expect.soft(bash(w, command, { env }), command).toBeNull();
			expect(listed(w.repo).map((l) => l.command)).toEqual(["git push"]);
		},
		TIMEOUT,
	);

	it(
		"denies a command that it cannot read, as in a window: it may push",
		() => {
			const w = world();
			const env = { ODIN_RUN: "1" };
			const denied = bash(w, "git $CMD", { env });
			expect(denied?.decision).toBe("deny");
			expect(denied?.reason).toContain("Write the command in plain words");
			expect(denied).toEqual(bash(w, "git $CMD"));
			expect(listed(w.repo)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"lets the second model through only when the developer said so for this night, and nothing beside it",
		() => {
			const w = world();
			const env = { ODIN_RUN: "1" };
			const denied = bash(w, "odin cross run --role review", { env });
			expect(denied.decision).toBe("deny");
			expect(denied.reason).toContain("Go on without the second model");
			const state = JSON.parse(stateFor(2));
			writeState(w.repo, JSON.stringify({ ...state, cross: true }));
			expect(bash(w, "odin cross run --role review", { env })).toBeNull();
			for (const command of [
				"odin cross run --role review && git push",
				"gh pr create --fill",
			])
				expect.soft(bash(w, command, { env })?.decision, command).toBe("deny");
			// Of a window nobody said so.
			expect(bash(w, "odin cross run --role review").decision).toBe("deny");
			writeState(w.repo, JSON.stringify({ ...state, cross: "yes" }));
			expect(bash(w, "odin cross run", { env }).decision).toBe("deny");
		},
		TIMEOUT,
	);

	it(
		"stays silent with the night off, but denies what leaves the computer when its state cannot be read",
		() => {
			const w = world({ night: null });
			const env = { ODIN_RUN: "1" };
			expect(bash(w, "git push", { env })).toBeNull();
			expect(bash(w, "git $CMD", { env })).toBeNull();
			writeState(w.repo, "{");
			const denied = bash(w, "git push", { env });
			expect(denied?.decision).toBe("deny");
			expect(denied?.reason).toMatch(/cannot be told.*state\.json/);
			expect(bash(w, "git $CMD", { env })?.decision).toBe("deny");
			expect(bash(w, "git commit -m x", { env })).toBeNull();
			expect(listed(w.repo).map((l) => l.command)).toEqual(["git push"]);
		},
		TIMEOUT,
	);
});
