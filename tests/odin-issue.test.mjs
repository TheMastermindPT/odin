// tests/odin-issue.test.mjs — contract tests for odin issue drafts (slice
// S20-odin-issue-reports, D43, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md): the helper
// skills/_shared/odin-issue.mjs and the SessionStart hook
// hooks/odin-issue-pending.mjs, spawned in throwaway repositories.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { withEnv } from "./fixtures/zoo/repo.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(ROOT, "skills", "_shared", "odin-issue.mjs");
const PENDING_HOOK = join(ROOT, "hooks", "odin-issue-pending.mjs");
const TEST_TIMEOUT = scaled(60_000);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const ID = /^\d{8}-\d{6}-[0-9a-f]{8}$/;
const VERSION = JSON.parse(
	readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8"),
).version;

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "odin-s20-"))).replaceAll(
	"\\",
	"/",
);
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
const fresh = (name) => `${TMP}/${name}${count++}`;

/** A repository on main and a linked worktree on `feat/x`. */
function fixture() {
	const repo = initRepo(fresh("repo"));
	const wt = fresh("wt");
	git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
	return { repo, wt };
}

const commonDir = (dir) =>
	git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
const issuesDir = (dir) => `${commonDir(dir)}/odin/issues`;

function issue(cwd, args, env = {}) {
	const res = spawnSync(process.execPath, [HELPER, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 30_000,
		env: withEnv({ ODIN_PRIVATE_TERMS: undefined, ...env }),
	});
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
}

const sha8 = (text) =>
	createHash("sha256").update(text).digest("hex").slice(0, 8);
const draftedId = (stdout) => stdout.match(/drafted (\S+) /)?.[1];

/** The id of a minimal draft made in `cwd`. */
const make = (cwd, trigger, title) =>
	draftedId(
		issue(cwd, [
			"draft",
			"--trigger",
			trigger,
			"--component",
			"c",
			"--title",
			title,
			"--what",
			"w",
			"--repro",
			"r",
		]).stdout,
	);

/** The pending-drafts hook run on a SessionStart event in `cwd` (or raw stdin). */
function start(cwd, stdin) {
	const res = spawnSync(process.execPath, [PENDING_HOOK], {
		input:
			stdin ??
			JSON.stringify({
				hook_event_name: "SessionStart",
				source: "startup",
				cwd,
			}),
		encoding: "utf-8",
		timeout: 30_000,
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

/** The additionalContext of a hook run that printed one. */
function contextOf(out) {
	expect(out.status).toBe(0);
	const parsed = JSON.parse(out.stdout);
	expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
	return parsed.hookSpecificOutput.additionalContext;
}

const BASIC = [
	"draft",
	"--trigger",
	"broken",
	"--component",
	"lane.mjs",
	"--title",
	"lane breaks on X",
	"--what",
	"It printed a broken line.",
	"--repro",
	"Run lane.mjs --paths a.",
];

describe("odin issue drafts (S20)", () => {
	it(
		"draft writes the issue body to the common dir",
		() => {
			const { repo } = fixture();
			const res = issue(repo, [...BASIC, "--diagnostic", "lane: broken: boom"]);
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			const id = draftedId(res.stdout);
			expect(id).toMatch(ID);
			expect(res.stdout).toBe(
				`odin-issue: drafted ${id} (0 project value(s), 0 secret-like value(s) removed)\n`,
			);
			const body = readFileSync(`${issuesDir(repo)}/${id}.md`, "utf8");
			// A broken draft carries its regression skeleton (W2a S5c) between the
			// repro and the footer; its text is pinned in the skeleton tests below.
			const [head, rest] = body.split("## Regression fixture skeleton\n");
			expect(head).toBe(
				`## What happened\nIt printed a broken line.\n\n## Where\n- odin ${VERSION}, \`lane.mjs\`\n\n## Diagnostic\n~~~\nlane: broken: boom\n~~~\n\n## Minimal repro\nRun lane.mjs --paths a.\n\n`,
			);
			expect(
				rest.endsWith(
					"\n~~~\n\n---\nTrigger: broken. Privacy: 0 project value(s) and 0 secret-like value(s) were replaced with placeholders.\n",
				),
			).toBe(true);
			expect(id.endsWith(sha8(body))).toBe(true);
			const meta = JSON.parse(
				readFileSync(`${issuesDir(repo)}/${id}.json`, "utf8"),
			);
			expect(meta).toEqual({
				v: 1,
				id,
				created: expect.stringMatching(ISO),
				trigger: "broken",
				agentJudged: false,
				component: "lane.mjs",
				title: "lane breaks on X",
				stripped: { project: 0, secrets: 0 },
			});

			const plain = issue(repo, BASIC);
			const plainBody = readFileSync(
				`${issuesDir(repo)}/${draftedId(plain.stdout)}.md`,
				"utf8",
			);
			expect(plainBody).not.toContain("## Diagnostic");
			expect(plainBody).toContain("## Where\n- odin");

			const judged = issue(
				repo,
				BASIC.map((word) => (word === "broken" ? "judgment" : word)),
			);
			const judgedId = draftedId(judged.stdout);
			expect(
				readFileSync(`${issuesDir(repo)}/${judgedId}.md`, "utf8"),
			).toContain(
				"\n---\nTrigger: judgment (agent-judged). Privacy: 0 project value(s) and 0 secret-like value(s) were replaced with placeholders.\n",
			);
			expect(
				JSON.parse(readFileSync(`${issuesDir(repo)}/${judgedId}.json`, "utf8"))
					.agentJudged,
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"draft replaces project and secret-like values with placeholders",
		() => {
			const repo = initRepo(fresh("repo"));
			git(repo, "switch", "-q", "-c", "feat/secret-plan");
			git(repo, "remote", "add", "origin", "https://example.com/acme/app.git");
			const top = git(repo, "rev-parse", "--show-toplevel");
			const home = homedir().replaceAll("\\", "/");
			const odinRoot = ROOT.replaceAll("\\", "/");
			const values = [
				`${top}/src/app.ts`,
				`${top.replaceAll("/", "\\")}\\src\\app.ts`,
				`${home}/notes.txt`,
				"C:\\Other\\x.txt",
				"/srv/data/x.txt",
				"~/x.txt",
				"feat/secret-plan",
				"https://example.com/acme/app.git",
				`ghp_${"a".repeat(36)}`,
				"token=abc123",
				"me@example.com",
				`${odinRoot}/skills/_shared/lane.mjs`,
				"skills/_shared/lane.mjs",
				"/odin:implement",
				"https://github.com/TheMastermindPT/odin/issues/1",
			].join(" ");
			const scrubbed =
				"<project>/src/app.ts <project>\\src\\app.ts <home>/notes.txt <path> <path> <path> <branch> <project-remote> <secret> token=<secret> <email> <odin>/skills/_shared/lane.mjs skills/_shared/lane.mjs /odin:implement https://github.com/TheMastermindPT/odin/issues/1";
			const res = issue(repo, [
				"draft",
				"--trigger",
				"broken",
				"--component",
				values,
				"--title",
				values,
				"--what",
				values,
				"--repro",
				values,
				"--diagnostic",
				values,
			]);
			expect(res.stderr).toBe("");
			const id = draftedId(res.stdout);
			// Each of the five fields carries 8 project and 3 secret-like values.
			expect(res.stdout).toBe(
				`odin-issue: drafted ${id} (40 project value(s), 15 secret-like value(s) removed)\n`,
			);
			const body = readFileSync(`${issuesDir(repo)}/${id}.md`, "utf8");
			expect(body).toContain(`## What happened\n${scrubbed}\n`);
			expect(body).toContain(`- odin ${VERSION}, \`${scrubbed}\``);
			expect(body).toContain(`~~~\n${scrubbed}\n~~~`);
			expect(body).toContain(`## Minimal repro\n${scrubbed}\n`);
			expect(body).toContain(
				"Privacy: 40 project value(s) and 15 secret-like value(s) were replaced with placeholders.",
			);
			const meta = JSON.parse(
				readFileSync(`${issuesDir(repo)}/${id}.json`, "utf8"),
			);
			expect(meta.title).toBe(scrubbed);
			expect(meta.component).toBe(scrubbed);
			expect(meta.stripped).toEqual({ project: 40, secrets: 15 });

			const one = issue(repo, [
				...BASIC.slice(0, 6),
				"t",
				"--what",
				values,
				"--repro",
				"r",
			]);
			expect(one.stdout).toMatch(
				/\(8 project value\(s\), 3 secret-like value\(s\) removed\)\n$/,
			);
			const oneId = draftedId(one.stdout);
			expect(readFileSync(`${issuesDir(repo)}/${oneId}.md`, "utf8")).toContain(
				"Privacy: 8 project value(s) and 3 secret-like value(s) were replaced",
			);

			if (process.platform === "win32") {
				const upper = issue(repo, [
					...BASIC.slice(0, 7),
					"--what",
					`${top.toUpperCase()}/src/app.ts`,
					"--repro",
					"r",
				]);
				const upperId = draftedId(upper.stdout);
				expect(
					readFileSync(`${issuesDir(repo)}/${upperId}.md`, "utf8"),
				).toContain("## What happened\n<project>/src/app.ts\n");
			}

			const onMain = initRepo(fresh("repo"));
			const kept = issue(onMain, [
				...BASIC.slice(0, 7),
				"--what",
				"main is fine",
				"--repro",
				"r",
			]);
			expect(kept.stdout).toMatch(/\(0 project value\(s\), 0 secret-like/);
			expect(
				readFileSync(
					`${issuesDir(onMain)}/${draftedId(kept.stdout)}.md`,
					"utf8",
				),
			).toContain("## What happened\nmain is fine\n");
		},
		TEST_TIMEOUT,
	);

	it(
		"draft closes the privacy gaps found in review",
		() => {
			const whatOf = (cwd, what) => {
				const res = issue(cwd, [
					...BASIC.slice(0, 7),
					"--what",
					what,
					"--repro",
					"r",
				]);
				expect(res.stderr).toBe("");
				const id = draftedId(res.stdout);
				const meta = JSON.parse(
					readFileSync(`${issuesDir(cwd)}/${id}.json`, "utf8"),
				);
				const body = readFileSync(`${issuesDir(cwd)}/${id}.md`, "utf8");
				return { what: body.split("\n")[1], stripped: meta.stripped };
			};
			const repo = initRepo(fresh("repo"));
			git(repo, "switch", "-q", "-c", "feat/secret-plan");
			git(repo, "remote", "add", "origin", "git@github.com:acme/app.git");
			const top = git(repo, "rev-parse", "--show-toplevel");
			const gaps = [
				"DB_PASSWORD=hunter2",
				"GITHUB_TOKEN=x1",
				"client_secret=abc",
				'token = "abc 123"',
				"password: 'p w'",
				"xoxe-1234567890ab",
				"xoxc-1234567890ab",
				"git@github.com:acme/app.git",
				"file:///opt/acme/x.mjs",
				"PATH=/usr/bin:/srv/app/bin",
				"on feat/secret-plan.",
				"origin/feat/secret-plan",
				"refs/heads/feat/secret-plan",
				"vitest@3.2.4",
				`${top}-secrets/x.txt`,
				"https://github.com/TheMastermindPT/odin/issues/1",
			].join(" ");
			expect(whatOf(repo, gaps)).toEqual({
				what: "DB_PASSWORD=<secret> GITHUB_TOKEN=<secret> client_secret=<secret> token = \"<secret>\" password: '<secret>' <secret> <secret> <project-remote> file://<path> PATH=<path> on <branch>. origin/<branch> refs/heads/<branch> vitest@3.2.4 <path> https://github.com/TheMastermindPT/odin/issues/1",
				stripped: { project: 7, secrets: 7 },
			});

			const credentialed = initRepo(fresh("repo"));
			const url = "https://user:tok3n@example.com/acme/app.git";
			git(credentialed, "remote", "add", "origin", url);
			expect(whatOf(credentialed, `see ${url}`)).toEqual({
				what: "see <project-remote>",
				stripped: { project: 1, secrets: 0 },
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"drafts are listed, shown and closed from any worktree",
		() => {
			const { repo, wt } = fixture();
			expect(issue(repo, ["list"])).toEqual({
				status: 0,
				stdout: "drafts: 0\n",
				stderr: "",
			});
			const a = make(wt, "broken", "A");
			const b = make(repo, "contradiction", "B");
			const both = `${a} | broken | A\n${b} | contradiction | B\ndrafts: 2\n`;
			expect(issue(repo, ["list"]).stdout).toBe(both);
			expect(issue(wt, ["list"]).stdout).toBe(both);

			expect(issue(wt, ["show", a])).toEqual({
				status: 0,
				stdout: `repo: TheMastermindPT/odin\ntitle: A\nbody-file: ${issuesDir(repo)}/${a}.md\n`,
				stderr: "",
			});

			const url = "https://github.com/TheMastermindPT/odin/issues/9";
			expect(
				issue(wt, ["close", a, "--outcome", "filed", "--url", url]),
			).toEqual({ status: 0, stdout: `closed: ${a} (filed)\n`, stderr: "" });
			const closed = `${issuesDir(repo)}/closed`;
			expect(existsSync(`${closed}/${a}.md`)).toBe(true);
			expect(existsSync(`${issuesDir(repo)}/${a}.json`)).toBe(false);
			expect(existsSync(`${issuesDir(repo)}/${a}.md`)).toBe(false);
			expect(
				JSON.parse(readFileSync(`${closed}/${a}.json`, "utf8")),
			).toMatchObject({
				id: a,
				title: "A",
				outcome: "filed",
				url,
				closed: expect.stringMatching(ISO),
			});
			expect(issue(repo, ["list"]).stdout).toBe(
				`${b} | contradiction | B\ndrafts: 1\n`,
			);

			expect(issue(repo, ["close", b, "--outcome", "dropped"]).stdout).toBe(
				`closed: ${b} (dropped)\n`,
			);
			expect(
				JSON.parse(readFileSync(`${closed}/${b}.json`, "utf8")),
			).toMatchObject({ outcome: "dropped", url: null });
			expect(issue(repo, ["list"]).stdout).toBe("drafts: 0\n");
			expect(readdirSync(closed).sort()).toEqual(
				[`${a}.json`, `${a}.md`, `${b}.json`, `${b}.md`].sort(),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"bad odin-issue calls are broken and write nothing",
		() => {
			const { repo } = fixture();
			const id = draftedId(issue(repo, BASIC).stdout);
			const queue = issuesDir(repo);
			const snapshot = () =>
				readdirSync(queue, { recursive: true }).sort().join("|");
			const before = snapshot();
			const without = (name) => {
				const at = BASIC.indexOf(name);
				return [...BASIC.slice(0, at), ...BASIC.slice(at + 2)];
			};
			const noRepo = join(TMP, "no-repo.json");
			writeFileSync(noRepo, JSON.stringify({ name: "odin", version: "1" }));
			const cases = [
				[["send"], "unknown command: send"],
				[[], "unknown command: undefined"],
				[
					BASIC.map((w) => (w === "broken" ? "maybe" : w)),
					"trigger must be broken, rejected-prompt, contradiction or judgment",
				],
				[without("--title"), "draft needs --title"],
				[without("--component"), "draft needs --component"],
				[without("--what"), "draft needs --what"],
				[without("--repro"), "draft needs --repro"],
				[without("--trigger"), "draft needs --trigger"],
				[[...BASIC, "--bogus", "x"], "unknown option: --bogus"],
				[
					[
						...BASIC.map((w) => (w === "broken" ? "judgment" : w)),
						"--command",
						"x",
					],
					"--command and --files go only with --trigger broken",
				],
				[
					[
						...BASIC.map((w) => (w === "broken" ? "contradiction" : w)),
						"--files",
						"a.ts",
					],
					"--command and --files go only with --trigger broken",
				],
				[[...without("--title"), "--title"], "--title needs a value"],
				[["list", "--all", "x"], "unknown option: --all"],
				[["show", "nope"], "no pending draft: nope"],
				[["close", "nope", "--outcome", "dropped"], "no pending draft: nope"],
				[
					["close", id, "--outcome", "filed"],
					"--url is required for filed and commented",
				],
				[
					["close", id, "--outcome", "commented"],
					"--url is required for filed and commented",
				],
				[
					["close", id, "--outcome", "lost"],
					"outcome must be filed, commented or dropped",
				],
				[["show", id], "plugin.json has no GitHub repository URL", noRepo],
			];
			for (const [args, detail, manifest] of cases) {
				const env = manifest ? { ODIN_PLUGIN_MANIFEST: manifest } : {};
				expect(issue(repo, args, env), args.join(" ")).toEqual({
					status: 2,
					stdout: "",
					stderr: `odin-issue: broken: ${detail}\n`,
				});
				expect(snapshot(), args.join(" ")).toBe(before);
			}

			const outside = fresh("outside");
			mkdirSync(outside);
			const res = issue(outside, BASIC);
			expect(res.status).toBe(2);
			expect(res.stdout).toBe("");
			expect(res.stderr.startsWith("odin-issue: broken: ")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"session start shows pending odin issue drafts",
		() => {
			const { repo, wt } = fixture();
			expect(start(wt)).toEqual({ status: 0, stdout: "" });
			const a = draftedId(issue(repo, BASIC).stdout);
			expect(contextOf(start(wt))).toBe(
				"[odin] 1 odin issue draft pending — /odin:issue",
			);
			const b = draftedId(
				issue(
					wt,
					BASIC.map((w) => (w === "broken" ? "judgment" : w)),
				).stdout,
			);
			expect(contextOf(start(repo))).toBe(
				"[odin] 2 odin issue drafts pending — /odin:issue",
			);
			issue(repo, ["close", a, "--outcome", "dropped"]);
			expect(contextOf(start(wt))).toBe(
				"[odin] 1 odin issue draft pending — /odin:issue",
			);
			issue(repo, ["close", b, "--outcome", "dropped"]);
			expect(start(wt)).toEqual({ status: 0, stdout: "" });

			const outside = fresh("outside");
			mkdirSync(outside);
			expect(start(outside)).toEqual({ status: 0, stdout: "" });

			expect(contextOf(start(wt, "{oops"))).toBe(
				"[odin-hook] issue drafts not checked: the hook event is not valid JSON",
			);

			const fileQueue = initRepo(fresh("repo"));
			mkdirSync(`${commonDir(fileQueue)}/odin`, { recursive: true });
			writeFileSync(issuesDir(fileQueue), "not a folder");
			expect(
				contextOf(start(fileQueue)).startsWith(
					"[odin-hook] issue drafts not checked: ",
				),
			).toBe(true);

			const dangling = fresh("dangling");
			mkdirSync(dangling);
			writeFileSync(
				join(dangling, ".git"),
				`gitdir: ${TMP}/missing/.git/worktrees/x\n`,
			);
			expect(
				contextOf(start(dangling)).startsWith(
					"[odin-hook] issue drafts not checked: git refused ",
				),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);
});

describe("odin issue prose (S20)", () => {
	const read = (path) =>
		existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : "";

	it("the issue skill asks before filing and the workflow says when to draft", () => {
		const skillPath = "skills/issue/SKILL.md";
		const skill = read(skillPath);
		expect(skill, skillPath).toMatch(/^---\r?\nname: issue\r?\n/);
		for (const phrase of [
			/odin-issue\.mjs" list/,
			/odin-issue\.mjs" show <id>/,
			/gh issue list -R <repo> --state open --search/,
			/gh issue create -R <repo> --title '<title>' --body-file <body-file>/,
			/gh issue comment <number> -R <repo> --body-file <body-file>/,
			/one `ask_user_question` that shows the exact title, body and command/i,
			/the approval hook asks again/i,
			/a declined approval prompt is a stop/i,
			/odin-issue\.mjs" close <id> --outcome <filed\|commented\|dropped>/,
			/never the project being worked in/i,
		])
			expect(skill, `${skillPath} ${phrase}`).toMatch(phrase);
		const workflowPath = "skills/_shared/candidate-workflow.md";
		const workflow = read(workflowPath);
		for (const phrase of [
			/odin-issue\.mjs" draft --trigger <broken\|rejected-prompt\|contradiction\|judgment>/,
			/drafting is local; filing happens only through `\/odin:issue`/i,
			/never carries project code/i,
		])
			expect(workflow, `${workflowPath} ${phrase}`).toMatch(phrase);
	});
});

describe("odin issue quoting and reach (S20 revision 1)", () => {
	const text = (path) =>
		existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : "";

	it("skills single-quote agent-written values", () => {
		for (const path of [
			"skills/issue/SKILL.md",
			"skills/_shared/candidate-workflow.md",
		]) {
			expect(text(path), path).toMatch(/single-quote each value/i);
			expect(text(path), path).toMatch(/--title '<title>'/);
			expect(text(path), path).not.toMatch(/--title "<title>"/);
		}
		for (const path of ["skills/_shared/candidate-workflow.md"]) {
			expect(text(path), path).toMatch(/--what '<what happened>'/);
			expect(text(path), path).toMatch(/--repro '<minimal steps/);
		}
	});
	it("the commit skill points to the odin Problems section", () => {
		for (const path of ["skills/commit/SKILL.md"]) {
			expect(text(path), path).toMatch(/odin Problems/);
			expect(text(path), path).toMatch(
				/odin-issue\.mjs" draft --trigger rejected-prompt/,
			);
		}
	});

	it("the filing question has four options", () => {
		for (const path of ["skills/issue/SKILL.md"]) {
			for (const phrase of [
				/with four options/i,
				/comment on the best open match/i,
				/edit when no match was found/i,
				/free-text answer/i,
			])
				expect(text(path), `${path} ${phrase}`).toMatch(phrase);
			expect(text(path), path).not.toMatch(/one option per listed open issue/i);
		}
	});
});

// W2a Slice 5c: a `broken` draft carries a scrubbed starter regression test, and
// the scrubber also removes personal names, environment values and the developer's
// own private terms (ODIN_PRIVATE_TERMS).
describe("odin issue regression skeleton (W2a S5c)", () => {
	const SECTION = "## Regression fixture skeleton\n";
	const FOOTER_START = "~~~\n\n---\nTrigger: broken. Privacy: ";

	/** The draft `args` makes in `cwd`: its id, body and the skeleton's code. */
	function drafted(cwd, args, env = {}) {
		const res = issue(cwd, args, env);
		expect(res.stderr, args.join(" ")).toBe("");
		const id = draftedId(res.stdout);
		const body = readFileSync(`${issuesDir(cwd)}/${id}.md`, "utf8");
		const code = body.match(
			/## Regression fixture skeleton\n[\s\S]*?\n(~{3,})js\n([\s\S]*?)\n\1\n/,
		)?.[2];
		return { id, body, code };
	}

	/** `node --check` on `code` written as a module: the skeleton is valid JavaScript. */
	function expectValidModule(code) {
		const file = `${fresh("skeleton")}.mjs`;
		writeFileSync(file, code);
		const res = spawnSync(process.execPath, ["--check", file], {
			encoding: "utf-8",
		});
		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);
	}

	it(
		"a broken draft gets a skeleton naming the command, the files and the observed output",
		() => {
			const repo = initRepo(fresh("repo"));
			const top = git(repo, "rev-parse", "--show-toplevel");
			const odinRoot = ROOT.replaceAll("\\", "/");
			const { body, code } = drafted(repo, [
				...BASIC,
				"--diagnostic",
				"lane: broken: boom",
				"--command",
				`node ${odinRoot}/skills/_shared/lane.mjs --paths src/app.ts`,
				"--files",
				`src/app.ts tests/app.test.ts ${top}/docs/x.md /srv/other/y.txt ../up.txt`,
			]);
			expect(body).toContain(
				`## Minimal repro\nRun lane.mjs --paths a.\n\n${SECTION}`,
			);
			expect(code).toBeDefined();
			for (const line of [
				"// tests/regression-lane-mjs.test.mjs — regression: lane breaks on X",
				'import { cleanupZoo, shellWords, ZOO_TIMEOUT, zooRepo } from "./fixtures/zoo/repo.mjs";',
				'const COMMAND = "node <odin>/skills/_shared/lane.mjs --paths src/app.ts";',
				'\t"src/app.ts", // .ts file; its contents are not in the draft',
				'\t"tests/app.test.ts", // .ts file; its contents are not in the draft',
				'\t"docs/x.md", // .md file; its contents are not in the draft',
				'// Left out: "<path>" is outside the repository.',
				'// Left out: "../up.txt" is outside the repository.',
				'const OBSERVED = "lane: broken: boom";',
				"// Run lane.mjs --paths a.",
				'describe("regression: lane breaks on X", () => {',
				'\tit("lane.mjs no longer breaks", () => {',
				"\t\texpect(output).not.toContain(OBSERVED);",
				"// Expected behaviour: TODO. The draft records what went wrong, not what should happen.",
				'\t\texpect.fail("TODO: pin the expected result");',
			])
				expect(code).toContain(line);
			expect(code).not.toContain("TODO: set COMMAND");
			expect(code).not.toContain("/srv/other");
			expectValidModule(code);
			expect(
				body.endsWith(
					`${FOOTER_START}2 project value(s) and 0 secret-like value(s) were replaced with placeholders.\n`,
				),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"the skeleton says what the draft lacks instead of inventing it",
		() => {
			const repo = initRepo(fresh("repo"));
			const { code } = drafted(repo, BASIC);
			for (const line of [
				"const COMMAND = null; // TODO: the draft did not record the command line; rebuild it from the repro below.",
				"const FILES = []; // The draft names no files: add the ones the repro needs (relative paths).",
				"const OBSERVED = null; // TODO: the draft carries no diagnostic; record what odin printed.",
				'\t\texpect(COMMAND, "TODO: set COMMAND").not.toBe(null);',
				'\t\texpect(OBSERVED, "TODO: set OBSERVED").not.toBe(null);',
			])
				expect(code).toContain(line);
			expect(code).not.toContain("expect(output).not.toContain(OBSERVED)");
			expectValidModule(code);

			const placeholder = drafted(repo, [
				...BASIC,
				"--command",
				"node tool.mjs --token=abc123",
			]).code;
			expect(placeholder).toContain(
				'const COMMAND = "node tool.mjs --token=<secret>";',
			);
			expect(placeholder).toContain(
				"// A <…> placeholder in COMMAND stands for a value the draft removed; replace it by hand.",
			);

			const fenced = drafted(repo, [
				...BASIC,
				"--diagnostic",
				"a ~~~~ run of tildes",
			]).body;
			expect(fenced).toContain(SECTION);
			expect(fenced).toMatch(/\n~~~~~js\n[\s\S]*\n~~~~~\n\n---\n/);
		},
		TEST_TIMEOUT,
	);

	it(
		"drafts that are not broken get no skeleton",
		() => {
			const repo = initRepo(fresh("repo"));
			for (const trigger of ["rejected-prompt", "contradiction", "judgment"]) {
				const { body, code } = drafted(
					repo,
					BASIC.map((w) => (w === "broken" ? trigger : w)),
				);
				expect(body, trigger).not.toContain("Regression fixture skeleton");
				expect(code, trigger).toBeUndefined();
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"personal names, environment values and absolute paths never reach the draft or its skeleton",
		() => {
			const repo = initRepo(fresh("acmevault"));
			const wt = fresh("acmewt");
			git(repo, "worktree", "add", "-q", "-b", "feat/y", wt);
			const author = ["Ada", "Quillfeather"];
			const authorEmail = `${author[0].toLowerCase()}@quillhost`;
			git(repo, "config", "user.name", author.join(" "));
			git(repo, "config", "user.email", authorEmail);
			const top = git(wt, "rev-parse", "--show-toplevel");
			// Fake values made at run time, never committed as literals.
			const user = ["zelda", "quark"].join("");
			const envValue = ["zq", "Xy7".repeat(6)].join("");
			const token = ["ghp", "_", "b".repeat(36)].join("");
			const env = {
				USERNAME: user,
				USER: user,
				ODIN_FAKE_CREDENTIAL: envValue,
			};
			const repoName = basename(repo);
			const wtName = basename(wt);
			const text = [
				`C:\\Users\\${user}\\proj\\a.txt`,
				`/home/${user}/proj/a.txt`,
				`/Users/${user}/proj/a.txt`,
				`user ${user} ran it`,
				`in ${repoName} and ${wtName}`,
				`value ${envValue}`,
				`MY_SETTING=${envValue}`,
				token,
				["me", "example.com"].join("@"),
				author.join(" "),
				`${author[0]} said`,
				authorEmail,
			].join(" ");
			const { body, code } = drafted(
				wt,
				[
					"draft",
					"--trigger",
					"broken",
					"--component",
					"lane.mjs",
					"--title",
					text,
					"--what",
					text,
					"--repro",
					text,
					"--diagnostic",
					text,
					"--command",
					`node x.mjs ${text}`,
					"--files",
					`${top}/src/${repoName}.ts /home/${user}/y.ts`,
				],
				env,
			);
			expect(code).toBeDefined();
			for (const [label, where] of [
				["draft", body],
				["skeleton", code],
			]) {
				for (const leak of [
					user,
					envValue,
					repoName,
					wtName,
					author[1],
					"quillhost",
					token,
					"example.com",
					"C:\\Users",
					"/home/",
					"/Users/",
				])
					expect(where.toLowerCase(), `${label}: ${leak}`).not.toContain(
						leak.toLowerCase(),
					);
				expect(where, `${label}: author first name`).not.toMatch(/\bAda\b/i);
			}
			expect(body).toContain(
				"<path> <path> <path> user <user> ran it in <repo-name> and <repo-name> value <env> MY_SETTING=<env> <secret> <email> <author> <author> said <author>",
			);
			expect(code).toContain('\t"src/<repo-name>.ts", // .ts file');
			expect(code).toContain(
				'// Left out: "<path>" is outside the repository.',
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"generic names and odin's own name are not treated as personal",
		() => {
			const repo = initRepo(fresh("repo"));
			const { body } = drafted(
				repo,
				[
					...BASIC.slice(0, 7),
					"--what",
					"the runner ran node on odin",
					"--repro",
					"r",
				],
				{ USERNAME: "runner", USER: "node" },
			);
			expect(body).toContain("## What happened\nthe runner ran node on odin\n");
		},
		TEST_TIMEOUT,
	);

	it(
		"ODIN_PRIVATE_TERMS redacts every listed term; unset lists none; unreadable is broken",
		() => {
			const repo = initRepo(fresh("repo"));
			const termA = ["Project", "Falcon"].join(" ");
			const termB = ["falcon", "corp"].join("");
			const terms = `${fresh("terms")}.txt`;
			writeFileSync(terms, `${termA}\n\n  ${termB}  \r\n`);
			const what = `${termA} for ${termB.toUpperCase()} ok`;
			const args = [
				...BASIC.slice(0, 7),
				"--what",
				what,
				"--repro",
				"r",
				"--command",
				`node x.mjs ${termB}`,
			];

			const set = drafted(repo, args, { ODIN_PRIVATE_TERMS: terms });
			expect(set.body).toContain(
				"## What happened\n<private> for <private> ok\n",
			);
			expect(set.code).toContain('const COMMAND = "node x.mjs <private>";');
			for (const where of [set.body, set.code])
				for (const term of [termA, termB])
					expect(where.toLowerCase()).not.toContain(term.toLowerCase());
			expect(set.body).toContain("Privacy: 3 project value(s)");

			const unset = drafted(repo, args);
			expect(unset.body).toContain(`## What happened\n${what}\n`);
			// A different repro, so this draft never shares the unset one's id (same body
			// in the same second would collide on <id>.md).
			const emptyArgs = args.map((a) => (a === "r" ? "r-empty" : a));
			const empty = drafted(repo, emptyArgs, { ODIN_PRIVATE_TERMS: "" });
			expect(empty.body).toContain(`## What happened\n${what}\n`);

			const queue = issuesDir(repo);
			const before = readdirSync(queue).sort().join("|");
			const missing = `${fresh("no-terms")}.txt`;
			expect(issue(repo, args, { ODIN_PRIVATE_TERMS: missing })).toEqual({
				status: 2,
				stdout: "",
				stderr: `odin-issue: broken: cannot read ODIN_PRIVATE_TERMS file ${missing} (ENOENT)\n`,
			});
			const folder = fresh("terms-dir");
			mkdirSync(folder);
			expect(issue(repo, args, { ODIN_PRIVATE_TERMS: folder })).toEqual({
				status: 2,
				stdout: "",
				stderr: `odin-issue: broken: cannot read ODIN_PRIVATE_TERMS file ${folder} (EISDIR)\n`,
			});
			expect(readdirSync(queue).sort().join("|")).toBe(before);
		},
		TEST_TIMEOUT,
	);

	// S5c-3: a line starting with `#` is a comment in the terms file, never a term, so a
	// lone `#` or a `# heading` never redacts the `#` of an issue number.
	it(
		"ODIN_PRIVATE_TERMS skips # comment lines; a term with regex characters still redacts",
		() => {
			const repo = initRepo(fresh("repo"));
			const terms = `${fresh("terms")}.txt`;
			writeFileSync(
				terms,
				"# client list\n#\n  # indented note\nAcme (EU)+\n\n",
			);
			const { body } = drafted(
				repo,
				[
					...BASIC.slice(0, 7),
					"--what",
					"Acme (EU)+ repo: see issue #12, heading # client list",
					"--repro",
					"r-comments",
				],
				{ ODIN_PRIVATE_TERMS: terms },
			);
			expect(body).toContain(
				"## What happened\n<private> repo: see issue #12, heading # client list\n",
			);
		},
		TEST_TIMEOUT,
	);

	it("the issue skill shows the skeleton and files it only on the developer's OK", () => {
		const skill = readFileSync(join(ROOT, "skills/issue/SKILL.md"), "utf8");
		for (const phrase of [
			/a `broken` draft's body carries a \*\*Regression fixture skeleton\*\* section/i,
			/for a `broken` draft the body shown includes its regression fixture skeleton, in full/i,
			/the skeleton is never filed or committed without the developer's explicit OK/i,
		])
			expect(skill, phrase.source).toMatch(phrase);
		const workflow = readFileSync(
			join(ROOT, "skills/_shared/candidate-workflow.md"),
			"utf8",
		);
		expect(workflow).toMatch(
			/\[--command '<the command line that broke>'\] \[--files '<repo-relative paths>'\]/,
		);
		expect(workflow).toMatch(/ODIN_PRIVATE_TERMS/);
	});
});
