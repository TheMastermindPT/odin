// tests/pr-text.test.mjs: the check of a pull request's finished text before it is sent
// (odin#122): the helper (skills/_shared/pr-text.mjs) spawned in fixture repositories, the
// pattern of a repository's own folder, the hook that asks before `gh pr create|edit`
// (hooks/approve-outward-actions.mjs), and the pr skill read as a file. Paths and
// token-shaped values are built from parts, so this file holds none.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { runHook } from "./helpers/outward-hook.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = join(ROOT, "skills", "_shared", "pr-text.mjs");
const TEST_TIMEOUT = scaled(60_000);

const TMP = realPosix(mkdtempSync(join(tmpdir(), "odin-pr-text-")));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const HOME = ["C:", "Users", "alice", "notes"].join("\\");
const TOKEN = `ghp_${"a1B2".repeat(9)}`;

let count = 0;
/** A repository whose main folder and linked worktree have names of their own. */
const newRepo = () => {
	const n = count++;
	const dir = initRepo(`${TMP}/main-place${n}`);
	const linked = `${TMP}/linked-place${n}`;
	git(dir, "worktree", "add", "-q", "-b", "feat/x", linked);
	return { dir, linked };
};

/** The helper's answer about `body` (lines or bytes) in `cwd`. */
const check = (cwd, body, { args = [], env = {} } = {}) => {
	const file = `${TMP}/body${count++}.md`;
	writeFileSync(file, Array.isArray(body) ? `${body.join("\n")}\n` : body);
	const res = spawnSync(process.execPath, [HELPER, "--body", file, ...args], {
		cwd,
		encoding: "utf-8",
		env: { ...process.env, ...env },
	});
	return { status: res.status, out: res.stdout, err: res.stderr };
};

/** `said` without the home-folder findings: the temp folder that holds the fixtures lies in
    a home folder on some computers, so each path of a fixture may be one too. */
const withoutHome = (said) =>
	said.replace(/body line \d+: personal-path(?:\n|, |(?=\)))/g, "");

/** The repository-path answer of `check`, whatever home folder the fixtures lie in. */
const checkPlaces = (cwd, body) => {
	const res = check(cwd, body);
	return { ...res, out: withoutHome(res.out) };
};

const CLEAN = { status: 0, out: "pr-text: clean\n", err: "" };
const found = (...lines) => ({
	status: 1,
	out: lines.map((line) => `${line}\n`).join(""),
	err: "",
});

describe("pr-text.mjs: the finished text of a pull request", () => {
	it(
		"names the line and the rule of a home folder, a token and a private term, never the text",
		() => {
			const { dir } = newRepo();
			const terms = `${TMP}/terms.txt`;
			writeFileSync(terms, "Blue Heron\n");
			const body = ["## Summary", `kept in ${HOME}`, "", TOKEN, "a blue heron"];
			expect(
				check(dir, body, {
					args: ["--title", `use ${TOKEN}`],
					env: { ODIN_PRIVATE_TERMS: terms },
				}),
			).toEqual(
				found(
					"title: github-token",
					"body line 2: personal-path",
					"body line 4: github-token",
					"body line 5: private-term",
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"finds the folders of every worktree and the git folder, with either slash",
		() => {
			const { dir, linked } = newRepo();
			const back = (path) => path.replaceAll("/", "\\");
			const body = [
				`see ${dir}/src/a.ts`,
				`open '${back(linked)}\\r.json'`,
				`{"file":"${back(linked).replaceAll("\\", "\\\\")}\\\\r.json"}`,
				`(${dir}/.git/odin/x)`,
				`file://${dir.startsWith("/") ? "" : "/"}${linked}.`,
			];
			const all = body.map((_, i) => `body line ${i + 1}: repository-path`);
			expect(checkPlaces(dir, body)).toEqual(found(...all));
			expect(checkPlaces(linked, body)).toEqual(found(...all));
		},
		TEST_TIMEOUT,
	);

	it(
		"finds a home folder in a path that was escaped for JSON twice, once a line",
		() => {
			const { dir } = newRepo();
			const once = HOME.replaceAll("\\", "\\\\");
			const twice = once.replaceAll("\\", "\\\\");
			expect(check(dir, [HOME, once, twice])).toEqual(
				found(
					"body line 1: personal-path",
					"body line 2: personal-path",
					"body line 3: personal-path",
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"finds a git folder that lies outside the worktree",
		() => {
			const dir = `${TMP}/apart${count++}`;
			const store = `${TMP}/store${count++}`;
			mkdirSync(dir);
			git(dir, "init", "-q", `--separate-git-dir=${store}`);
			expect(checkPlaces(dir, ["a", `${store}/odin/log`])).toEqual(
				found("body line 2: repository-path"),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"passes the project's own text about paths",
		() => {
			const { dir } = newRepo();
			expect(
				check(dir, [
					"The rule reads `C:/Users/...`, `C:\\Users\\<name>` and /home/runner/work.",
					"It ran in /home/runner.",
					"Reads `.env.example` and src/a.ts; see https://example.com/home/page",
					"- .odin/artifacts/reviews/r.md: merge_status clear",
				]),
			).toEqual(CLEAN);
			const others = `${dir}-other and ${dir}2 are other folders`;
			expect(check(dir, [others]).out).not.toContain("repository-path");
		},
		TEST_TIMEOUT,
	);

	it(
		"is broken, never clean, on a text it cannot read or a wrong call",
		() => {
			const { dir } = newRepo();
			const broken = (res, detail) => {
				expect(res).toMatchObject({ status: 2, out: "" });
				expect(res.err).toMatch(/^pr-text: broken: /);
				expect(res.err).toContain(detail);
			};
			broken(check(dir, [" "]), "is empty");
			broken(check(dir, Buffer.from(`\ufeff${HOME}`, "utf16le")), "UTF-8");
			broken(check(dir, "a\0b"), "UTF-8");
			broken(check(dir, ["x"], { args: ["--frob"] }), "--frob");
			broken(
				check(dir, ["x"], { env: { ODIN_PRIVATE_TERMS: `${TMP}/none` } }),
				"ODIN_PRIVATE_TERMS",
			);
			const outside = `${TMP}/outside${count++}`;
			mkdirSync(outside);
			broken(check(outside, ["x"]), "not a git repository");
			const none = spawnSync(process.execPath, [HELPER], {
				cwd: dir,
				encoding: "utf-8",
			});
			broken(
				{ status: none.status, out: none.stdout, err: none.stderr },
				"--body",
			);
		},
		TEST_TIMEOUT,
	);
});

describe("placePattern: a folder of this computer in a text", () => {
	const hits = async (path, windows, lines) => {
		const { placePattern } = await import("../skills/_shared/pr-text.mjs");
		const pattern = placePattern(path, windows);
		return lines.filter((line) => pattern?.test(line) ?? false);
	};

	it("reads a Windows folder in any case and in its Git Bash form", async () => {
		const lines = [
			"see c:/WORK/App/x",
			"/c/work/app",
			"/mnt/c/work/app.",
			"vscode://file/C:/work/app",
		];
		const others = [
			"D:/work/app",
			"abc:/work/app",
			"C:/work/app-2",
			"C:/work/app.old",
			"x/c/work/app",
		];
		expect(await hits("C:/work/app", true, [...lines, ...others])).toEqual(
			lines,
		);
	});

	it("keeps the case of a POSIX folder, and takes no web address for one", async () => {
		const lines = ["cd /srv/app", "(/srv/app/x)"];
		const others = ["/SRV/app", "https://example.com/srv/app", "a/srv/app"];
		expect(await hits("/srv/app", false, [...lines, ...others])).toEqual(lines);
	});

	it("never takes the root of a disk for a repository's folder", async () => {
		expect(await hits("/", false, ["/", "a / b"])).toEqual([]);
		expect(await hits("C:/", true, ["C:/x", "C:"])).toEqual([]);
	});
});

describe("the question before gh pr create|edit", () => {
	const ask = (command, cwd, tool = "Bash") => {
		const event = { tool_name: tool, tool_input: { command }, cwd };
		const out = JSON.parse(runHook(JSON.stringify(event)).stdout);
		const { permissionDecision, permissionDecisionReason } =
			out.hookSpecificOutput;
		expect(permissionDecision).toBe("ask");
		return withoutHome(permissionDecisionReason);
	};
	const CREATE = "[odin-hook] outward action: gh pr create";
	const NO_BODY =
		" (the pull request body was not checked: the command gives none; answer no to look at it first)";

	it(
		"names what the check finds in the body file and the title",
		() => {
			const { dir, linked } = newRepo();
			writeFileSync(`${linked}/b.md`, `one\nsee ${dir}/x\n`);
			const holds = (found) =>
				` (the pull request text holds ${found}; answer no to change it)`;
			const said = `${CREATE}${holds("body line 2: repository-path")}`;
			for (const command of [
				"gh pr create --title t --body-file b.md",
				"gh pr create --title t --body-file=b.md",
				"gh pr create -dF b.md -t t",
				"gh pr create -Fb.md",
			])
				expect(ask(command, linked), command).toBe(said);
			expect(ask(`cd ${linked} && gh pr create -F b.md`, dir)).toBe(said);
			expect(ask("gh pr create --body-file b.md", linked, "PowerShell")).toBe(
				said,
			);
			expect(ask("gh pr edit 7 --body-file b.md", linked)).toBe(
				said.replace("create", "edit"),
			);
			expect(ask(`gh pr create -t "${TOKEN}" -b "see ${dir}/x"`, linked)).toBe(
				`${CREATE}${holds("title: github-token, body line 1: repository-path")}`,
			);
			expect(ask("git push && gh pr create -F b.md", linked)).toBe(
				`[odin-hook] outward action: git push${holds("body line 2: repository-path")}`,
			);
			expect(ask(`gh pr create --fill --title "${TOKEN}"`, linked)).toBe(
				`${CREATE}${holds("title: github-token")}${NO_BODY}`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"says when the text could not be checked, and nothing about a clean one",
		() => {
			const { linked } = newRepo();
			writeFileSync(`${linked}/ok.md`, "fine\n");
			for (const command of [
				"gh pr create -t t -F ok.md",
				"gh pr create -t t -b fine",
				'gh pr create -t t -b ""',
			])
				expect(ask(command, linked), command).toBe(CREATE);
			for (const command of ["gh pr edit 7 --title t", "gh pr edit 7 -B main"])
				expect(ask(command, linked), command).toBe(
					CREATE.replace("create", "edit"),
				);
			for (const command of [
				"gh pr create",
				"gh pr create --fill",
				"gh pr create --fill --title t",
				"gh pr create --template ok.md",
				"gh pr create --web",
			])
				expect(ask(command, linked), command).toBe(`${CREATE}${NO_BODY}`);
			for (const command of [
				"gh pr create -F none.md",
				"gh pr create -F -",
				'gh pr create -t t -F "$BODY_FILE"',
				'gh pr create -F ok.md -t "$TITLE"',
				'bash -c "gh pr create -F ok.md"',
			])
				expect(ask(command, linked), command).toContain(
					`${CREATE} (the pull request text was not checked: `,
				);
		},
		TEST_TIMEOUT,
	);
});

describe("the pr skill runs the check", () => {
	const skill = () =>
		readFileSync(join(ROOT, "skills/pr/SKILL.md"), "utf-8").replace(
			/\r\n/g,
			"\n",
		);
	const CALL =
		'node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/pr-text.mjs" --body <body-path> --title "<title>"';

	it("at the start of step 3, before it asks, after each edit and before it sends", () => {
		const text = skill();
		const step = text.slice(
			text.indexOf("## 3. Ask Once, Then Send"),
			text.indexOf("## 4. Close"),
		);
		expect(text.split(CALL)).toHaveLength(2);
		expect(step.indexOf(CALL)).toBeGreaterThan(-1);
		expect(step.indexOf(CALL)).toBeLessThan(step.indexOf("Ask one"));
		expect(step).toContain("then run the text check and ask again");
		expect(step).toContain(
			"On send, run the target check again (exit 1 or 2 stops as before, and nothing is sent) and the text check again",
		);
	});
});
