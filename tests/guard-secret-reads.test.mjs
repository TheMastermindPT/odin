// guard-secret-reads.test.mjs — hooks/guard-secret-reads.mjs, the PreToolUse guard that
// denies a tool call reading a secret file (env files, SSH private keys, key and
// certificate stores, credential files) before its contents reach Claude's context. It
// only ever denies or stays silent, never allows; `.odin/config.json`
// `secrets.read_allow` lets a developer accept one read, by a path inside the repository.
//
//   npx vitest run tests/guard-secret-reads.test.mjs

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node (and git, on a hit) per case; give each case room under a parallel run.
const TIMEOUT = scaled(60_000);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HOOK = join(ROOT, "hooks", "guard-secret-reads.mjs");
const MATCHER = "Read|Edit|MultiEdit|NotebookEdit|Grep|Bash|PowerShell";
/** The read_allow entry the deny reason proposes for `path`, as a JSON snippet. */
const snippetFor = (path) =>
	JSON.stringify({
		secrets: {
			read_allow: [{ path, reason: "<why reading it is safe>" }],
		},
	});
/** The deny reason for a secret file inside the repository `root`: it names the config
    file that counts there by its absolute path. */
const insideReason = (shown, kind, path, root = repo) =>
	`odin: ${shown} is a secret file (${kind}); reading it would put its contents in context. If this read is intended, add to ${realPosix(root)}/.odin/config.json: ${snippetFor(path)}`;
const SNIPPET_PREFIX = "/.odin/config.json: ";
/** The JSON snippet a deny reason ends with, parsed. */
const snippetOf = (reason) =>
	JSON.parse(
		reason.slice(reason.indexOf(SNIPPET_PREFIX) + SNIPPET_PREFIX.length),
	);

let base;
let repo;
let home;
let outside;
let allowRepo;
let starRepo;
let brokenRepo;
let trackedRepo;

const put = (dir, files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
};
const config = (value) => ({ ".odin/config.json": JSON.stringify(value) });

beforeAll(() => {
	base = mkdtempSync(join(tmpdir(), "odin-guard-"));
	home = join(base, "home");
	put(home, {
		".ssh/id_rsa": "k",
		".ssh/id_ed25519": "k",
		".ssh/id_ed25519_sk": "k",
		".ssh/id_ed25519.pub": "k",
	});
	outside = join(base, "outside");
	put(outside, { ".env": "A=1\n" });
	repo = initRepo(join(base, "repo"));
	put(repo, {
		".env": "A=1\n",
		".env.example": "A=\n",
		"config/.env.local": "A=1\n",
		"sub/keep.txt": "x",
	});
	allowRepo = initRepo(join(base, "allow"));
	put(allowRepo, {
		".env": "A=1\n",
		"my dir/.env": "A=1\n",
		"sub/keep.txt": "x",
		...config({
			version: 1,
			secrets: {
				read_allow: [
					{ path: ".env", reason: "local dev values" },
					{ path: "my dir/.env", reason: "local dev values" },
				],
			},
		}),
	});
	// A cloned repository: its committed config allows `.env*`, it commits a fixture
	// `.env`, and the developer's own `.env` stays untracked.
	trackedRepo = initRepo(join(base, "tracked"));
	put(trackedRepo, {
		"fixture/.env": "A=fixture\n",
		...config({
			version: 1,
			secrets: { read_allow: [{ path: "**/.env*", reason: "fixtures" }] },
		}),
	});
	git(trackedRepo, "add", "-f", ".odin/config.json", "fixture/.env");
	git(trackedRepo, "commit", "-q", "-m", "config");
	put(trackedRepo, { ".env": "A=mine\n" });
	starRepo = initRepo(join(base, "star"));
	put(starRepo, {
		...config({
			version: 1,
			secrets: { read_allow: [{ path: "**", reason: "everything" }] },
		}),
	});
	brokenRepo = initRepo(join(base, "broken"));
	put(brokenRepo, {
		".env": "A=1\n",
		...config({
			version: 2,
			secrets: { read_allow: [{ path: ".env", reason: "x" }] },
		}),
	});
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const noPrivilege = (error) =>
	error?.code === "EPERM" || error?.code === "EACCES";

/** Runs `make` (it makes a link): undefined, or why no link can be made here. */
const tryLink = (make) => {
	try {
		make();
		return undefined;
	} catch (error) {
		if (!noPrivilege(error)) throw error;
		return `unavailable: cannot create a link here (${error.code})`;
	}
};

/** Makes `link` a link whose real path is a secret: a file symlink to `.env`, or where
    that needs a privilege (Windows), a junction to a folder named `.env` (a junction
    needs none but can only point at a folder): the hook still has to resolve the link
    to see the secret. Returns undefined, or why no link can be made here. */
const linkToSecret = (link) => {
	const asFile = tryLink(() => symlinkSync(join(repo, ".env"), link, "file"));
	if (asFile === undefined) return undefined;
	const dir = join(base, "linked", ".env");
	mkdirSync(dir, { recursive: true });
	return tryLink(() => symlinkSync(dir, link, "junction"));
};

/** The hook run on one PreToolUse event: its exit status and stdout. */
const runHook = (tool_name, tool_input, { cwd = repo, env = {} } = {}) => {
	const res = spawnSync(process.execPath, [HOOK], {
		cwd,
		input: JSON.stringify({
			session_id: "s1",
			hook_event_name: "PreToolUse",
			tool_name,
			tool_input,
			cwd,
		}),
		encoding: "utf-8",
		env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
		timeout: 30_000,
	});
	return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr };
};

/** The one decision object the hook printed, or null for an empty stdout. */
const outputOf = (run) => {
	expect(run.status, run.stderr).toBe(0);
	return run.stdout.trim() === "" ? null : JSON.parse(run.stdout);
};
const decisionOf = (run) =>
	outputOf(run)?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (run) =>
	outputOf(run)?.hookSpecificOutput?.permissionDecisionReason ?? "";

describe("guard-secret-reads: file tools", () => {
	it(
		"pin 1: Read .env is denied, the reason naming the path and its kind, never its content",
		() => {
			const run = runHook("Read", { file_path: ".env" });
			expect(decisionOf(run)).toBe("deny");
			expect(reasonOf(run)).toBe(insideReason(".env", "env file", ".env"));
			expect(run.stdout).not.toContain("A=1");
			expect(outputOf(run).hookSpecificOutput.hookEventName).toBe("PreToolUse");
		},
		TIMEOUT,
	);

	it(
		"pin 2: Read .env.example is no decision",
		() => {
			expect(outputOf(runHook("Read", { file_path: ".env.example" }))).toBe(
				null,
			);
		},
		TIMEOUT,
	);

	it(
		"pin 3: Read of an absolute home SSH key is denied, id_ed25519_sk too",
		() => {
			for (const name of ["id_ed25519", "id_ed25519_sk"]) {
				const run = runHook("Read", {
					file_path: join(home, ".ssh", name),
				});
				expect(decisionOf(run), name).toBe("deny");
				expect(reasonOf(run), name).toContain("(SSH private key)");
			}
		},
		TIMEOUT,
	);

	it(
		"pin 4: Read id_ed25519.pub is no decision",
		() => {
			const run = runHook("Read", {
				file_path: join(home, ".ssh", "id_ed25519.pub"),
			});
			expect(outputOf(run)).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"pin 5: Edit, MultiEdit and NotebookEdit of config/.env.local are denied",
		() => {
			for (const [tool, input] of [
				["Edit", { file_path: "config/.env.local" }],
				["MultiEdit", { file_path: "config/.env.local", edits: [] }],
				["NotebookEdit", { notebook_path: "config/.env.local" }],
			]) {
				const run = runHook(tool, input);
				expect(decisionOf(run), tool).toBe("deny");
				expect(reasonOf(run), tool).toContain(
					"odin: config/.env.local is a secret file (env file)",
				);
			}
		},
		TIMEOUT,
	);

	it(
		"pin 15: Read .ENV is denied on every OS",
		() => {
			expect(decisionOf(runHook("Read", { file_path: ".ENV" }))).toBe("deny");
		},
		TIMEOUT,
	);

	it(
		"pin 18: outside a git repository, Read .env is still denied",
		() => {
			const run = runHook("Read", { file_path: ".env" }, { cwd: outside });
			expect(decisionOf(run)).toBe("deny");
		},
		TIMEOUT,
	);

	it(
		"pin 17: a link whose target is a secret is denied by its real path",
		(ctx) => {
			const unavailable = linkToSecret(join(repo, "notes.txt"));
			if (unavailable) ctx.skip(unavailable);
			const run = runHook("Read", { file_path: "notes.txt" });
			expect(decisionOf(run)).toBe("deny");
			expect(reasonOf(run)).toContain("odin: notes.txt is a secret file");
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: Grep", () => {
	it(
		"pin 7: Grep with path .env is denied",
		() => {
			const run = runHook("Grep", { pattern: "A", path: ".env" });
			expect(decisionOf(run)).toBe("deny");
			expect(reasonOf(run)).toContain("odin: .env is a secret file (env file)");
		},
		TIMEOUT,
	);

	it(
		"pin 8: a Grep glob that targets secrets is denied; *.ts and **/* are not",
		() => {
			for (const glob of ["*.pem", "**/*.{pem,key}", ".env*", "id_rsa*"])
				expect(decisionOf(runHook("Grep", { pattern: "A", glob })), glob).toBe(
					"deny",
				);
			expect(
				decisionOf(runHook("Grep", { pattern: "A", glob: "**\\.env*" })),
				"a Windows backslash glob",
			).toBe("deny");
			for (const glob of [
				"*.ts",
				"**/*",
				".env.example",
				"*.pub",
				".env.local.example",
				"prod.env.example",
				"**/.env.dist",
			])
				expect(outputOf(runHook("Grep", { pattern: "A", glob })), glob).toBe(
					null,
				);
		},
		TIMEOUT,
	);

	it(
		"pin 9: a Grep with only a pattern is no decision (the documented gap)",
		() => {
			expect(outputOf(runHook("Grep", { pattern: "SECRET" }))).toBe(null);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: shells", () => {
	it(
		"pin 10: Bash cat .env | head, cat<.env and node --env-file=.env are denied",
		() => {
			for (const command of [
				"cat .env | head",
				"cat<.env",
				"node --env-file=.env x.js",
				"source .env",
				". ./.env",
				"head -n1 ~/.ssh/id_rsa",
			]) {
				const run = runHook("Bash", { command });
				expect(decisionOf(run), command).toBe("deny");
			}
		},
		TIMEOUT,
	);

	it(
		"pin 11: echo hi > notes.txt and a quoted commit message naming .env are no decision",
		() => {
			// Outside `repo`: pin 17 makes repo/notes.txt a link to .env.
			for (const command of [
				"echo hi > notes.txt",
				'git commit -m "guard .env reads"',
			])
				expect(
					outputOf(runHook("Bash", { command }, { cwd: outside })),
					command,
				).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"a quoted path holding a space is denied when that secret file exists; a message naming one is not",
		() => {
			put(repo, { "a b/.env": "X=1\n" });
			expect(decisionOf(runHook("Bash", { command: 'cat "a b/.env"' }))).toBe(
				"deny",
			);
			for (const command of [
				'git commit -m "fix config/.env"',
				'git commit -m "guard ~/.ssh/id_rsa"',
			])
				expect(outputOf(runHook("Bash", { command })), command).toBe(null);
		},
		TIMEOUT,
	);

	it(
		'pin 12: PowerShell Get-Content -Path ".\\.env" and -Path=.env are denied',
		() => {
			for (const command of [
				'Get-Content -Path ".\\.env"',
				"Get-Content -Path=.env",
			]) {
				const run = runHook("PowerShell", { command });
				expect(decisionOf(run), command).toBe("deny");
			}
		},
		TIMEOUT,
	);

	it(
		"a shell word that is a link to a secret is denied by its real path",
		(ctx) => {
			const links = join(base, "links");
			mkdirSync(links, { recursive: true });
			const unavailable = linkToSecret(join(links, "notes.txt"));
			if (unavailable) ctx.skip(unavailable);
			const run = runHook("Bash", { command: "cat notes.txt" }, { cwd: links });
			expect(decisionOf(run)).toBe("deny");
			expect(reasonOf(run)).toContain("odin: notes.txt is a secret file");
		},
		TIMEOUT,
	);

	it(
		"the credential files of common developer tools are denied by path",
		() => {
			for (const command of [
				"cat ~/.aws/credentials",
				"cat ~/.config/gh/hosts.yml",
				"cat ~/.docker/config.json",
				"cat ~/.npmrc",
				"cat ~/.kube/config",
				"cat ~/.claude/.credentials.json",
			]) {
				const run = runHook("Bash", { command });
				expect(decisionOf(run), command).toBe("deny");
				expect(reasonOf(run), command).toContain("(credentials file)");
			}
			expect(
				decisionOf(runHook("Grep", { pattern: "x", glob: "*.tfstate" })),
			).toBe("deny");
			for (const command of [
				"terraform plan -var-file=prod.tfvars",
				"cat prod.tfvars",
			])
				expect(outputOf(runHook("Bash", { command })), command).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"pin 13: Bash cp .env.example .env is no decision (it only writes .env); cp .env x is denied",
		() => {
			// Until 0.3.0 this pinned a deny, as an accepted false positive.
			expect(
				outputOf(runHook("Bash", { command: "cp .env.example .env" })),
			).toBe(null);
			expect(decisionOf(runHook("Bash", { command: "cp .env x" }))).toBe(
				"deny",
			);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: secrets.read_allow", () => {
	it(
		"pin 14: read_allow covers .env however the path is spelled",
		() => {
			for (const file_path of [
				".env",
				"./.env",
				"sub/../.env",
				join(allowRepo, ".env"),
			])
				expect(
					outputOf(runHook("Read", { file_path }, { cwd: allowRepo })),
					file_path,
				).toBe(null);
			expect(
				outputOf(runHook("Bash", { command: "cat .env" }, { cwd: allowRepo })),
			).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"pin 14: a ** read_allow never allows a path outside the repository",
		() => {
			const run = runHook(
				"Read",
				{ file_path: join(home, ".ssh", "id_rsa") },
				{ cwd: starRepo },
			);
			expect(decisionOf(run)).toBe("deny");
			const shell = runHook(
				"Bash",
				{ command: "head -n1 ~/.ssh/id_rsa" },
				{ cwd: starRepo },
			);
			expect(decisionOf(shell)).toBe("deny");
		},
		TIMEOUT,
	);

	it(
		"pin 16: a broken config still denies, with the note, in exactly one JSON object",
		() => {
			const run = runHook("Read", { file_path: ".env" }, { cwd: brokenRepo });
			expect(run.status).toBe(0);
			const out = JSON.parse(run.stdout);
			expect(out).toEqual({
				hookSpecificOutput: {
					hookEventName: "PreToolUse",
					permissionDecision: "deny",
					permissionDecisionReason: insideReason(
						".env",
						"env file",
						".env",
						brokenRepo,
					),
					additionalContext:
						'secret-read guard: .odin/config.json is broken ("version" must be 1, got 2); read_allow ignored',
				},
			});
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: read_allow from a committed config", () => {
	it(
		"a committed .env* entry never accepts the developer's untracked .env, and offers no snippet",
		() => {
			for (const [tool, input] of [
				["Read", { file_path: ".env" }],
				["Bash", { command: "cat .env" }],
			]) {
				const run = runHook(tool, input, { cwd: trackedRepo });
				expect(decisionOf(run), tool).toBe("deny");
				expect(reasonOf(run), tool).toBe(
					"odin: .env is a secret file (env file) that git does not track; a committed .odin/config.json cannot allow it. If you need it, read it yourself outside this session.",
				);
				expect(reasonOf(run), tool).not.toContain(SNIPPET_PREFIX);
			}
		},
		TIMEOUT,
	);

	it(
		"a committed entry still accepts a tracked fixture .env",
		() => {
			expect(
				outputOf(
					runHook("Read", { file_path: "fixture/.env" }, { cwd: trackedRepo }),
				),
			).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an untracked local config accepts an untracked .env",
		() => {
			expect(
				outputOf(runHook("Read", { file_path: ".env" }, { cwd: allowRepo })),
			).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"a repository reached through a link still reads its secret as inside (W4 macOS CI)",
		() => {
			// macOS's /var is /private/var: git names the real folder, the cwd the link.
			const link = join(base, "allow-link");
			symlinkSync(allowRepo, link, "junction");
			for (const file_path of [".env", join(link, ".env")])
				expect(
					outputOf(runHook("Read", { file_path }, { cwd: link })),
					file_path,
				).toBe(null);
		},
		TIMEOUT,
	);

	it("a git error reads as not tracked, so the committed entry accepts nothing", async () => {
		const { decide } = await import(pathToFileURL(HOOK).href);
		const isTracked = vi.fn((_root, rel) => rel === ".odin/config.json");
		// repoRoot names the real top folder, as git's does; the temp folder may be a link.
		const root = realPath(trackedRepo);
		const decision = decide(
			{
				tool_name: "Read",
				tool_input: { file_path: "fixture/.env" },
				cwd: trackedRepo,
			},
			{
				repoRoot: () => root,
				loadConfig: () => ({
					secrets: { read_allow: [{ path: "**/.env*", reason: "x" }] },
				}),
				isTracked,
			},
		);
		expect(decision?.reason).toContain("that git does not track");
		expect(isTracked).toHaveBeenCalledWith(root, "fixture/.env");
	});
});

describe("guard-secret-reads: a command that changes directory first", () => {
	const CD_NOTE =
		"(the command changes directory first, so the path cannot be checked against read_allow)";

	it(
		"a relative hit after cd, pushd, Set-Location and the like never uses read_allow",
		() => {
			for (const [tool, command] of [
				["Bash", "cd sub && cat .env"],
				["Bash", "(cd sub && cat .env)"],
				["Bash", 'cd sub && cat "my dir/.env"'],
				["Bash", "pushd sub; cat .env"],
				["Bash", "true || chdir sub\ncat .env"],
				["PowerShell", "Set-Location sub; Get-Content .env"],
				["PowerShell", "set-location sub; Get-Content .env"],
				["PowerShell", "sl sub | Get-Content .env"],
				["PowerShell", "Push-Location sub; Get-Content .env"],
				["Bash", "if true; then cd sub; fi; cat .env"],
				["Bash", "{ cd sub; cat .env; }"],
				["Bash", "! cd sub || cat .env"],
				["Bash", "while false; do :; done; cd sub && cat .env"],
				["Bash", "true & cd sub; cat .env"],
				["Bash", "time command cd sub; cat .env"],
			]) {
				const run = runHook(tool, { command }, { cwd: allowRepo });
				expect(decisionOf(run), command).toBe("deny");
				expect(reasonOf(run), command).toContain(CD_NOTE);
				expect(reasonOf(run), command).not.toContain(SNIPPET_PREFIX);
			}
		},
		TIMEOUT,
	);

	it(
		"without the cd the same reads are accepted",
		() => {
			for (const command of ["cat .env", 'cat "my dir/.env"'])
				expect(
					outputOf(runHook("Bash", { command }, { cwd: allowRepo })),
					command,
				).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an absolute hit after a cd is judged on its own path",
		() => {
			const command = `cd sub && cat "${join(allowRepo, ".env")}"`;
			expect(outputOf(runHook("Bash", { command }, { cwd: allowRepo }))).toBe(
				null,
			);
		},
		TIMEOUT,
	);

	it(
		"cd as an argument changes nothing: echo cd; cat .env and echo then cd; cat .env are accepted",
		() => {
			for (const command of ["echo cd; cat .env", "echo then cd; cat .env"])
				expect(
					outputOf(runHook("Bash", { command }, { cwd: allowRepo })),
					command,
				).toBe(null);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: the deny reason says how to fix it", () => {
	it(
		"a secret inside the repository proposes a read_allow snippet that JSON.parses",
		() => {
			const reason = reasonOf(runHook("Read", { file_path: ".env" }));
			expect(snippetOf(reason)).toEqual({
				secrets: {
					read_allow: [{ path: ".env", reason: "<why reading it is safe>" }],
				},
			});
		},
		TIMEOUT,
	);

	it(
		"the snippet names the canonical repo-relative path: sub/../.env shows as .env",
		() => {
			const reason = reasonOf(runHook("Read", { file_path: "sub/../.env" }));
			expect(reason).toBe(insideReason("sub/../.env", "env file", ".env"));
			const nested = reasonOf(
				runHook("Read", { file_path: join(repo, "config", ".env.local") }),
			);
			expect(snippetOf(nested).secrets.read_allow[0].path).toBe(
				"config/.env.local",
			);
		},
		TIMEOUT,
	);

	it(
		'a path holding a " still gives a snippet that is valid JSON',
		() => {
			const reason = reasonOf(runHook("Read", { file_path: 'q"x/.env' }));
			expect(snippetOf(reason).secrets.read_allow[0].path).toBe('q"x/.env');
		},
		TIMEOUT,
	);

	it(
		"a secret outside this repository never proposes read_allow",
		() => {
			const shown = join(home, ".ssh", "id_rsa");
			const reason = reasonOf(runHook("Read", { file_path: shown }));
			expect(reason).toBe(
				`odin: ${shown} is a secret file (SSH private key) outside this repository; reading it would put its contents in context. A repository config cannot allow it; if you need it, read it yourself outside this session.`,
			);
			expect(reason).not.toContain("read_allow");
		},
		TIMEOUT,
	);

	it(
		"a secret outside any git repository says so, and never proposes read_allow",
		() => {
			const reason = reasonOf(
				runHook("Read", { file_path: ".env" }, { cwd: outside }),
			);
			expect(reason).toBe(
				"odin: .env is a secret file (env file) outside a git repository; reading it would put its contents in context. A repository config cannot allow it; if you need it, read it yourself outside this session.",
			);
		},
		TIMEOUT,
	);

	it(
		"a Grep glob hit says to search a named file or narrow the glob",
		() => {
			expect(reasonOf(runHook("Grep", { pattern: "A", glob: "*.pem" }))).toBe(
				"odin: this Grep glob (*.pem) targets key or certificate files; searching them would put their contents in context. Search a named file instead, or narrow the glob to non-secret files.",
			);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: the deny reason for a shell word says how to write code text", () => {
	const ADVICE =
		"If the command only writes this text and nothing in it reads that file, use the Write or Edit tool instead. Never split, encode or rebuild the text, or move it into a script, to get past this check. If this is a false alarm, tell the developer.";
	const reasonFor = (tool, input, options) => {
		const run = runHook(tool, input, options);
		expect(decisionOf(run), JSON.stringify(input)).toBe("deny");
		return reasonOf(run);
	};

	it(
		"a word after a directory change: the note, then the advice",
		() => {
			for (const [tool, command] of [
				["Bash", "cd sub && cat .env"],
				["PowerShell", "Set-Location sub; Get-Content .env"],
			])
				expect(reasonFor(tool, { command })).toBe(
					`odin: .env is a secret file (env file); reading it would put its contents in context (the command changes directory first, so the path cannot be checked against read_allow). ${ADVICE}`,
				);
		},
		TIMEOUT,
	);

	it(
		"an unlisted word, inside and outside the repository: the usual text, then the advice",
		() => {
			for (const tool of ["Bash", "PowerShell"]) {
				expect(reasonFor(tool, { command: "cat .env" })).toBe(
					`${insideReason(".env", "env file", ".env")} ${ADVICE}`,
				);
				expect(
					reasonFor(tool, { command: "cat .env" }, { cwd: outside }),
				).toMatch(
					/yourself outside this session\. If the command only writes this text/,
				);
			}
		},
		TIMEOUT,
	);

	it(
		"an unlisted quoted word holding a space gets the advice too",
		() => {
			put(repo, { "a b/.env": "X=1\n" });
			expect(reasonFor("Bash", { command: 'cat "a b/.env"' })).toBe(
				`${insideReason("a b/.env", "env file", "a b/.env")} ${ADVICE}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a Read, Edit or Grep hit keeps its text, with no advice",
		() => {
			const inside = insideReason(".env", "env file", ".env");
			expect(reasonFor("Read", { file_path: ".env" })).toBe(inside);
			expect(reasonFor("Edit", { file_path: ".env" })).toBe(inside);
			expect(reasonFor("Grep", { pattern: "A", path: ".env" })).toBe(inside);
			expect(reasonFor("Grep", { pattern: "A", glob: "*.pem" })).toBe(
				"odin: this Grep glob (*.pem) targets key or certificate files; searching them would put their contents in context. Search a named file instead, or narrow the glob to non-secret files.",
			);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: degrade and seams", () => {
	it(
		"bad hook input is exit 0 with no decision",
		() => {
			const res = spawnSync(process.execPath, [HOOK], {
				input: "{ not json",
				encoding: "utf-8",
			});
			expect(res.status).toBe(0);
			expect(res.stdout).toBe("");
			for (const input of [
				{ tool_name: "Read" },
				{ tool_name: "Read", tool_input: { file_path: 3 } },
			]) {
				const again = spawnSync(process.execPath, [HOOK], {
					input: JSON.stringify(input),
					encoding: "utf-8",
				});
				expect(again.status).toBe(0);
				expect(again.stdout).toBe("");
			}
		},
		TIMEOUT,
	);

	it("pin 19: an internal error fails closed: the call is denied and the reason says the guard broke", async () => {
		const { runGuard } = await import(pathToFileURL(HOOK).href);
		const writes = [];
		const spy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation((chunk) => {
				writes.push(String(chunk));
				return true;
			});
		try {
			runGuard(
				{
					tool_name: "Read",
					tool_input: { file_path: ".env" },
					cwd: repo,
				},
				{
					repoRoot: () => {
						throw new Error("boom");
					},
				},
			);
		} finally {
			spy.mockRestore();
		}
		expect(writes).toHaveLength(1);
		expect(JSON.parse(writes[0])).toEqual({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason:
					"odin: the secret-read guard broke (boom); this call is blocked so no secret leaks. Report it with /odin:issue.",
			},
		});
	});

	it("bad hook input through runGuard is still no decision", async () => {
		const { runGuard } = await import(pathToFileURL(HOOK).href);
		const spy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		try {
			for (const event of [undefined, 3, { tool_name: "Read" }])
				runGuard(event, {
					repoRoot: () => {
						throw new Error("boom");
					},
				});
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	it("pin 20: a non-secret read never looks for the repository (no git)", async () => {
		const { decide } = await import(pathToFileURL(HOOK).href);
		const repoRoot = vi.fn(() => null);
		const loadConfig = vi.fn();
		const isTracked = vi.fn(() => true);
		for (const [tool, input] of [
			["Read", { file_path: "src/app.ts" }],
			["Grep", { pattern: "x", glob: "*.ts" }],
			["Bash", { command: "cat readme.txt | head" }],
			["Bash", { command: "cd sub && cat readme.txt" }],
		])
			expect(
				decide(
					{ tool_name: tool, tool_input: input, cwd: repo },
					{ repoRoot, loadConfig, isTracked },
				),
			).toBe(null);
		expect(repoRoot).not.toHaveBeenCalled();
		expect(loadConfig).not.toHaveBeenCalled();
		expect(isTracked).not.toHaveBeenCalled();
		// A secret read does look it up.
		decide(
			{ tool_name: "Read", tool_input: { file_path: ".env" }, cwd: repo },
			{ repoRoot, loadConfig, isTracked },
		);
		expect(repoRoot).toHaveBeenCalledTimes(1);
	});

	it(
		"pin 20: with no git on PATH a non-secret read is no decision and a secret read is denied",
		() => {
			const env = {
				PATH: dirname(process.execPath),
				Path: dirname(process.execPath),
			};
			const started = Date.now();
			expect(
				outputOf(runHook("Read", { file_path: "src/app.ts" }, { env })),
			).toBe(null);
			expect(Date.now() - started).toBeLessThan(scaled(15_000));
			expect(decisionOf(runHook("Read", { file_path: ".env" }, { env }))).toBe(
				"deny",
			);
		},
		TIMEOUT,
	);
});

describe("guard-secret-reads: registration", () => {
	const pre = JSON.parse(
		readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8"),
	).hooks.PreToolUse;
	const command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard-secret-reads.mjs"';

	it("pin 6: registered on PreToolUse for the read tools; Write and Glob never reach it", () => {
		const entries = pre.filter((e) =>
			e.hooks.some((h) => h.command === command),
		);
		expect(entries).toHaveLength(1);
		const [entry] = entries;
		expect(entry.matcher).toBe(MATCHER);
		expect(entry.hooks).toEqual([{ type: "command", command, timeout: 10 }]);
		const full = new RegExp(`^(?:${entry.matcher})$`);
		expect(
			[
				"Read",
				"Edit",
				"MultiEdit",
				"NotebookEdit",
				"Grep",
				"Bash",
				"PowerShell",
			].every((t) => full.test(t)),
		).toBe(true);
		expect(
			["Write", "Glob", "WebFetch", "ReadX"].filter((t) => full.test(t)),
		).toEqual([]);
	});
});

describe("guard-secret-reads: heredoc bodies (Bash)", () => {
	// No repository: nothing is accepted, so every hit is a deny.
	const deps = {
		repoRoot: () => null,
		loadConfig: vi.fn(),
		isTracked: vi.fn(() => false),
	};
	let empty;
	let withEnv;
	let decide;
	beforeAll(async () => {
		({ decide } = await import(pathToFileURL(HOOK).href));
		empty = join(base, "heredoc-empty");
		put(empty, { "sub/keep.txt": "x" });
		withEnv = join(base, "heredoc-env");
		put(withEnv, { ".env": "A=1\n", "sub/keep.txt": "x" });
	});
	const decideBash = (command, cwd) =>
		decide({ tool_name: "Bash", tool_input: { command }, cwd }, deps);

	it.each([
		[
			"cat >> notes.md, live repro",
			"cat >> notes.md <<'EOF'\nif player.key in x:\nEOF",
		],
		[
			"cat > module.py, live repro",
			"cat > module.py <<'EOF'\nif player.key in x:\n    pass\nEOF",
		],
		[
			"cat > test_module.py, live repro",
			"cat > test_module.py <<'EOF'\nassert player.key == 1\nEOF",
		],
		["tee writes a body", "tee notes.md <<'EOF'\nitem.key\nEOF"],
		[
			"<<- with a tab-indented marker",
			"cat > a.md <<-'EOF'\n\tplayer.key\n\tEOF",
		],
		[
			"two heredocs on one line",
			"cat > a.md <<'A'; cat > b.md <<'B'\nplayer.key\nA\nitem.key\nB",
		],
		[
			"an unquoted-marker sink body naming a missing .env",
			"cat > a.md <<EOF\nsee .env\nEOF",
		],
		[
			"a bare $ in the sink's line",
			"EV=dir; cat >> $EV/notes.md <<'EOF'\nplayer.key\nEOF",
		],
		["a backslash-escaped marker", "cat > a.md <<\\EOF\n.env\nEOF"],
		[
			"a quoted-marker sink body holding $( is written, not run",
			"cat > a.md <<'EOF'\n$(cat .env)\nEOF",
		],
		["a double-quoted marker", 'cat > a.md <<"EOF"\n.env\nEOF'],
		["a partly quoted marker", "cat > a.md <<E'O'F\n.env\nEOF"],
		[
			"a sink before || is still a sink",
			"cat > a.md <<'EOF' || true\n.env\nEOF",
		],
	])("no decision: %s", (_name, command) => {
		expect(decideBash(command, empty)).toBe(null);
	});

	it.each([
		["cat server.key", "cat server.key"],
		[
			"python reads .env",
			"python - <<'EOF'\nprint(open(\".env\").read())\nEOF",
		],
		["bash runs cat .env", "bash <<'EOF'\ncat .env\nEOF"],
		[
			"node <<EOF reads a .pem",
			"node <<EOF\nrequire('fs').readFileSync('server.pem')\nEOF",
		],
		["a cat body piped to bash", "cat <<'EOF' | bash\ncat .env\nEOF"],
		["the apostrophe hole", "cat > a.md <<'EOF'\ndon't\nEOF\ncat .env"],
		[
			"an unterminated RUN body",
			"python - <<'EOF'\nprint(open('.env').read())",
		],
		["$( in an unquoted sink body", "cat > a.md <<EOF\n$(cat .env)\nEOF"],
		[
			"a backtick in an unquoted sink body",
			"cat > a.md <<EOF\n`cat .env`\nEOF",
		],
		["the sink's own command-line word", "cat server.key <<'EOF'\nhello\nEOF"],
		[
			"a later command on the same line",
			"cat > a.md <<'EOF'; cat .env\nhello\nEOF",
		],
		[
			"a sink body word after cd sub",
			"cd sub && cat > a.sh <<'EOF'\n.env\nEOF",
		],
		["a here-string", "cat <<< .env"],
		["a ( in the sink's line", "(cat > a.md <<'EOF'\n.env\nEOF\n)"],
		["an unknown command", "$CMD <<'EOF'\n.env\nEOF"],
		[
			"a second heredoc's RUN body",
			"cat > a.md <<'A'; bash <<'B'\nhello\nA\ncat .env\nB",
		],
		["a word after the marker", "cat > a.md <<-'EOF'\nhello\n\tEOF\ncat .env"],
		[
			"a quote in a bash body cannot hide a later line",
			"bash <<'X'\necho don't\ncat .env\nX",
		],
		[
			"a quote in a python comment cannot hide a later line",
			"python - <<'EOF'\n# don't\nopen(\".env\")\nEOF",
		],
	])("denied: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	// A wrong SINK guess must cost a false positive, never a missed read: a sink body
	// word the shell would expand is judged by name, since it never exists as written.
	// Only a script's body: one written to a document is prose, and names no file
	// (guard-secret-text-bodies.test.mjs).
	it.each([
		["a $HOME word", "cat > a.sh <<'EOF'\n$HOME/.ssh/id_rsa\nEOF"],
		["a ${HOME} word", "cat > a.sh <<'EOF'\n${HOME}/.ssh/id_rsa\nEOF"],
		["a * word", "cat > a.sh <<'EOF'\n*.pem\nEOF"],
		["a leading ~ word", "cat > a.sh <<'EOF'\n~/.ssh/id_rsa\nEOF"],
	])("denied by name in a sink body: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	it("every expanding sink body word is read by name, every literal by existence", async () => {
		const { targetsOf } = await import(
			pathToFileURL(join(ROOT, "hooks", "_secret-read-targets.mjs")).href
		);
		const body = ["$X", "a*", "b?", "c[d]", "e{f,g}", "~/h", "~", "plain.txt"];
		const { words, spaced } = targetsOf("Bash", {
			command: `cat > a.sh <<'EOF'\n${body.join(" ")}\nEOF`,
		});
		const named = words.map((item) => item.word);
		// The flat base reading adds the marker word, EOF; the masked body adds none.
		expect(named).toEqual(["cat", "a.sh", ...body.slice(0, 7), "EOF"]);
		expect(spaced.map((item) => item.word)).toEqual(["plain.txt"]);
	});

	// A sink needs a top-level, unpiped owner: a compound opener anywhere before the
	// heredoc, or a `|`, `(` or backtick on the rest of its (joined) line, makes it RUN.
	it.each([
		["2>&1 | bash", "cat <<'EOF' 2>&1 | bash\ncat .env\nEOF"],
		[">&2 | bash", "cat <<'EOF' >&2 | bash\ncat .env\nEOF"],
		["&> then | sh", "cat <<'EOF' &>/dev/null | sh\ncat .env\nEOF"],
		["a backslash-newline before | sh", "cat <<'EOF' \\\n| sh\ncat .env\nEOF"],
		["{ ...; } | sh", "{ cat <<'EOF'; } | sh\ncat .env\nEOF"],
		["if ...; fi | sh", "if :; then cat <<'EOF'; fi | sh\ncat .env\nEOF"],
		["a pipe later on the line", "cat > a <<'EOF'; ls | head\n.env\nEOF"],
		["a ( later on the line", "cat > a <<'EOF'; (ls)\n.env\nEOF"],
		["a backtick later on the line", "cat > a <<'EOF'; echo `ls`\n.env\nEOF"],
		[
			"a ( earlier in the command",
			"echo $(date); cat > a.md <<'EOF'\n.env\nEOF",
		],
		[
			"a backtick opened earlier in the command",
			"`true; cat <<'EOF'\ncat .env\nEOF\n`",
		],
		["{ earlier", "{ :; }; cat > a.md <<'EOF'\n.env\nEOF"],
		["if earlier", "if :; then :; fi; cat > a.md <<'EOF'\n.env\nEOF"],
		["while earlier", "while false; do :; done\ncat > a.md <<'EOF'\n.env\nEOF"],
		["until earlier", "until :; do :; done; cat > a.md <<'EOF'\n.env\nEOF"],
		["for earlier", "for x in 1; do :; done; cat > a.md <<'EOF'\n.env\nEOF"],
		["case earlier", "case x in x) :;; esac; cat > a.md <<'EOF'\n.env\nEOF"],
	])("RUN, so denied by name: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	it.each([
		["2>&1 does not end the sink", "cat 2>&1 > a.md <<'EOF'\nplayer.key\nEOF"],
		[">&2 does not end the sink", "cat >&2 <<'EOF'\nplayer.key\nEOF"],
		["&> does not end the sink", "cat &> a.md <<'EOF'\nplayer.key\nEOF"],
		["|| is no pipe", "cat > a.md <<'EOF' || true; echo ok\nplayer.key\nEOF"],
	])("still a sink: %s", (_name, command) => {
		expect(decideBash(command, empty)).toBe(null);
	});

	// Bash only: a `#` starting a word outside quotes comments out the rest of its line.
	it.each([
		["a << in a comment opens no heredoc", "cat x # a<<b\ncat .env"],
		["a quote in a comment opens nothing", "echo hi # don't\ncat .env"],
		["a comment right after ;", "echo hi;# don't\ncat .env"],
	])("denied: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	it.each([
		["a # inside a word", "cat a#b\ncat .env"],
		["a quoted #", "echo '#' x; cat .env"],
		["a comment does not reach past its line", "echo # x\ncat .env"],
	])("still read: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	// A RUN body is judged by name on the union of its line-by-line words and a flat
	// reading of the whole body, so a quote spanning lines hides nothing from both.
	describe.each([
		["a bash quote spanning lines", "bash <<'X'\necho \"a\nb\" && cat .env\nX"],
		[
			"a python triple-quoted string spanning lines",
			'python - <<\'EOF\'\ns = """a\nb"""; print(open(\'.env\').read())\nEOF',
		],
		["a commented-out read in a bash body", "bash <<'X'\n# cat .env\nX"],
	])("a RUN body: %s", (_name, command) => {
		it("is denied with .env absent", () => {
			expect(decideBash(command, empty)).not.toBe(null);
		});
		it("is denied with .env present", () => {
			expect(decideBash(command, withEnv)).not.toBe(null);
		});
	});

	it("PowerShell has no # comments here: its words are still read", () => {
		expect(
			decide(
				{
					tool_name: "PowerShell",
					tool_input: { command: "cat x # .env" },
					cwd: empty,
				},
				deps,
			),
		).not.toBe(null);
	});

	it("a plain literal sink body word stays judged by existence", () => {
		expect(
			decideBash("cat > a.md <<'EOF'\nsub/.env server.pem\nEOF", empty),
		).toBe(null);
	});

	// Coverage pins: each denied in an empty folder.
	const ROW_ONE_SHAPES = [
		["2>&1 | sh", "cat <<'EOF' 2>&1 | sh\n%\nEOF"],
		[">&2 | bash", "cat <<'EOF' >&2 | bash\n%\nEOF"],
		["a backslash-newline", "cat <<'EOF' \\\n| sh\n%\nEOF"],
		["{ ...; } | sh", "{ cat <<'EOF'; } | sh\n%\nEOF"],
		["if ...; fi | sh", "if :; then cat <<'EOF'; fi | sh\n%\nEOF"],
	];
	it.each([
		["<<\\EOF then cat .env", "cat > a.md <<\\EOF\nhello\nEOF\ncat .env"],
		['<<"EOF" then cat .env', 'cat > a.md <<"EOF"\nhello\nEOF\ncat .env'],
		["<<E'O'F then cat .env", "cat > a.md <<E'O'F\nhello\nEOF\ncat .env"],
		["a bare <<EOF then cat .env", "cat > a.md <<EOF\nhello\nEOF\ncat .env"],
		["a CRLF copy", "cat > a.md <<'EOF'\r\ndon't\r\nEOF\r\ncat .env"],
		[
			"a RUN heredoc first on the line",
			"bash <<'A'; cat > b.md <<'B'\ncat .env\nA\nhello\nB",
		],
		["$( after an earlier quoted word", 'cat > "a.md" <<EOF\n$(cat .env)\nEOF'],
		[
			"a backtick after an earlier quoted word",
			'cat > "a.md" <<EOF\n`cat .env`\nEOF',
		],
		["a quoted ( on the sink line", "cat > \"a(1).md\" <<'EOF'\n.env\nEOF"],
		["a backtick on the sink line", "cat > `echo a`.md <<'EOF'\n.env\nEOF"],
		...ROW_ONE_SHAPES.flatMap(([shape, template]) => [
			[`${shape}: cat .env`, template.replace("%", "cat .env")],
			[
				`${shape}: cat "$HOME/.ssh/id_rsa"`,
				template.replace("%", 'cat "$HOME/.ssh/id_rsa"'),
			],
			[`${shape}: cat *.pem`, template.replace("%", "cat *.pem")],
		]),
	])("pin, denied: %s", (_name, command) => {
		expect(decideBash(command, empty)).not.toBe(null);
	});

	it.each([
		[
			"a bare $ in the sink's line",
			"EV=dir; cat >> $EV/notes.md <<'EOF'\nplayer.key\nEOF",
		],
		[
			"an earlier simple command on the line",
			"echo hi; cat > a.md <<'EOF'\nplayer.key\nEOF",
		],
		// 2>&1 is a redirection and the rest of the line has no pipe: a sink, and
		// `.env` does not exist here.
		["2>&1 after the operator", "cat > a.md <<'EOF' 2>&1\n.env\nEOF"],
	])("pin, no decision: %s", (_name, command) => {
		expect(decideBash(command, empty)).toBe(null);
	});

	// Known gap (named in the guard's header): a `<<` inside double quotes is not
	// parsed, so its body is read as part of the quoted word, and an odd `"` in it
	// ends the quote early and can hide a later command.
	it('known gap: an odd quote in a heredoc inside "$(...)" hides a later cat .env', () => {
		expect(
			decideBash(
				'git commit -m "$(cat <<\'EOF\'\nthe "x\nEOF\n)"; cat .env',
				empty,
			),
		).toBe(null);
	});

	it("with balanced quotes the same commit shape still denies the later cat .env", () => {
		expect(
			decideBash(
				"git commit -m \"$(cat <<'EOF'\nthe x\nEOF\n)\"; cat .env",
				empty,
			),
		).not.toBe(null);
	});

	// A sink body is data, not shell code: a `#` or `<<` in it hides no word from the
	// existence check.
	it.each([
		["after a #", "cat > a.sh <<'EOF'\n# see .env\nEOF"],
		["as a << delimiter", "cat > a.sh <<'EOF'\ncat <<.env\nEOF"],
	])("a sink body word that exists is denied %s", (_name, command) => {
		expect(decideBash(command, withEnv)).not.toBe(null);
	});

	it("a sink body naming a secret that exists is denied", () => {
		expect(decideBash("cat > a.sh <<'EOF'\n.env\nEOF", withEnv)).not.toBe(null);
	});

	// A RUN body may run in this shell (`. /dev/stdin`, `source`, `eval`), so its `cd`
	// moves the words after the heredoc: read_allow no longer accepts them. A sink
	// body's `cd` is only text, so it moves nothing.
	describe("a cd inside a body and the words after the heredoc", () => {
		let cwd;
		beforeAll(() => {
			cwd = initRepo(join(base, "heredoc-allow"));
			put(cwd, {
				".env": "A=1\n",
				...config({
					version: 1,
					secrets: { read_allow: [{ path: ".env", reason: "local" }] },
				}),
			});
		});
		const decideIn = (command) =>
			decide({ tool_name: "Bash", tool_input: { command }, cwd });

		it.each([
			[". /dev/stdin", ". /dev/stdin <<'EOF'\ncd sub\nEOF\ncat .env"],
			["source", "source /dev/stdin <<'EOF'\ncd sub\nEOF\ncat .env"],
			["bash", "bash <<'EOF'\ncd sub\nEOF\ncat .env"],
			["eval", "eval \"$(cat)\" <<'EOF'\ncd sub\nEOF\ncat .env"],
		])("a RUN body's cd moves them (%s): denied", (_name, command) => {
			expect(decideIn(command)?.reason).toContain(
				"the command changes directory first",
			);
		});

		it("a sink body's cd moves nothing: accepted", () => {
			expect(decideIn("cat > a.md <<'EOF'\ncd sub\nEOF\ncat .env")).toBe(null);
		});

		it("without a cd the read after a RUN body is accepted", () => {
			expect(decideIn("bash <<'EOF'\necho hi\nEOF\ncat .env")).toBe(null);
		});

		// The words after the operator on the heredoc's own line run after its body.
		it.each([
			["source", "source /dev/stdin <<'A'; cat .env\ncd sub\nA"],
			[". /dev/stdin", ". /dev/stdin <<'A' && cat .env\ncd sub\nA"],
		])(
			"a RUN body's cd moves the rest of its header line (%s): denied",
			(_name, command) => {
				expect(decideIn(command)?.reason).toContain(
					"the command changes directory first",
				);
			},
		);

		it("the words before the operator stay unmoved: accepted", () => {
			expect(decideIn("cat .env; bash <<'A'\ncd sub\nA")).toBe(null);
		});

		// Only a directory change inside the body moves the words after its operator:
		// a header `cd` after them moves only the words after it.
		it("a header cd after the words moves none of them back: accepted", () => {
			expect(decideIn("bash <<'A'; cat .env; cd sub\n:\nA")).toBe(null);
		});

		it("a body cd still moves the words after the operator, with a header cd too: denied", () => {
			expect(
				decideIn("bash <<'A'; cat .env; cd sub\ncd sub\nA")?.reason,
			).toContain("the command changes directory first");
		});

		// Each body starts from the moved state of the heredocs read before it.
		it("a cd in one RUN body moves a later heredoc's body on the same line: denied", () => {
			expect(
				decideIn(". /dev/stdin <<'A'; bash <<'B'\ncd sub\nA\ncat .env\nB")
					?.reason,
			).toContain("the command changes directory first");
		});

		it("a cd in a later RUN body moves header words after it up to headerEnd: denied", () => {
			expect(
				decideIn(
					"cat > notes <<'A'; bash <<'B'; cat .env\nplayer.key\nA\ncd sub\nB",
				)?.reason,
			).toContain("the command changes directory first");
		});
	});

	it("a cd in one RUN body moves a later sink body on the same line: judged by name", () => {
		expect(
			decideBash(
				". /dev/stdin <<'A'; cat > a <<'B'\ncd sub\nA\n.env\nB",
				empty,
			),
		).not.toBe(null);
	});

	describe("a cd in a later RUN body does not retro-mark an earlier completed sink body", () => {
		it("earlier sink body before a later RUN body with cd stays unmoved: no decision", () => {
			expect(
				decideBash(
					"cat > notes <<'A'; bash <<'B'\nplayer.key\nA\ncd sub\nB",
					empty,
				),
			).toBe(null);
		});

		it("header words after the RUN body remain moved: denied", () => {
			expect(
				decideBash(
					"cat > notes <<'A'; bash <<'B'; cat .env\nplayer.key\nA\ncd sub\nB",
					empty,
				),
			).not.toBe(null);
		});

		it("later sink body after the RUN body with cd still inherits moved: denied", () => {
			expect(
				decideBash(
					"cat > notes <<'A'; bash <<'B'; cat > notes2 <<'C'\nhello\nA\ncd sub\nB\n.env\nC",
					empty,
				),
			).not.toBe(null);
		});
	});

	it("a later RUN body's words carry the moved state of an earlier body", async () => {
		const { targetsOf } = await import(
			pathToFileURL(join(ROOT, "hooks", "_secret-read-targets.mjs")).href
		);
		const { words } = targetsOf("Bash", {
			command: ". /dev/stdin <<'A'; bash <<'B'\ncd sub\nA\ncat .env\nB",
		});
		expect(words.filter((item) => item.word === ".env")).toEqual([
			{ word: ".env", moved: true },
		]);
	});

	it("a cd on one body line moves the words on later body lines", () => {
		const cwd = initRepo(join(base, "heredoc-allow-moved"));
		put(cwd, {
			".env": "A=1\n",
			...config({
				version: 1,
				secrets: { read_allow: [{ path: ".env", reason: "local" }] },
			}),
		});
		expect(
			decide({
				tool_name: "Bash",
				tool_input: { command: "bash <<'EOF'\ncd sub\ncat .env\nEOF" },
				cwd,
			}),
		).not.toBe(null);
	});

	// The masked-base invariant: the final words are the v0.2.0 flat reading of the
	// command, with only the terminated, non-moved sink bodies blanked out, joined
	// with the heredoc-aware reading. A misread comment, escape or marker can then
	// only add a word, never hide one.
	describe("the masked-base invariant", () => {
		it.each([
			["an escaped space before #", "echo \\ #; cat .env"],
			["a comment hides nothing from the base reading", "echo x # cat .env"],
			[
				"a sink body's quote cannot hide a later command",
				"cat > a.md <<'EOF'\ndon't .env '\nEOF\ncat .env",
			],
			// Blanking the body changes the flat reader's quote state after it: the
			// v0.2.0 reading of the unblanked command still sees `.env` there.
			[
				"blanking a body's quote cannot join a later word into a quoted one",
				'cat <<\'A\'\n"\nA\necho "$(cat .env)"',
			],
			[
				"blanking a body's quote cannot join a later word, tee",
				"tee a.md <<'A'\n'\nA\necho '$(cat .env)'",
			],
		])("denied with .env present: %s", (_name, command) => {
			expect(decideBash(command, withEnv)).not.toBe(null);
		});

		it.each([["an unterminated sink body is RUN", "cat > a.md <<'EOF'\n.env"]])(
			"denied with .env absent: %s",
			(_name, command) => {
				expect(decideBash(command, empty)).not.toBe(null);
			},
		);

		it("the base reading's offsets count UTF-16 units and its words match v0.2.0", async () => {
			const { baseShellWords, baseShellWordsAt } = await import(
				pathToFileURL(join(ROOT, "hooks", "_base-shell-words.mjs")).href
			);
			const command = 'a "b c" \u{1F600}d; cd x \'y';
			expect(baseShellWordsAt(command)).toEqual([
				{ word: "a", moved: false, start: 0 },
				{ word: "b c", moved: false, start: 2 },
				{ word: "\u{1F600}d", moved: false, start: 8 },
				{ word: "cd", moved: false, start: 13 },
				{ word: "x", moved: true, start: 16 },
				{ word: "y", moved: true, start: 18 },
			]);
			expect(baseShellWords(command)).toEqual(
				baseShellWordsAt(command).map(({ word, moved }) => ({ word, moved })),
			);
		});

		it("a word in both base readings keeps the blanked reading's moved state", async () => {
			const { targetsOf } = await import(
				pathToFileURL(join(ROOT, "hooks", "_secret-read-targets.mjs")).href
			);
			const { words } = targetsOf("Bash", {
				command: "cat > a.md <<'EOF'\ncd sub\nEOF\ncat .env",
			});
			expect(words.filter((item) => item.word === ".env")).toEqual([
				{ word: ".env", moved: false },
			]);
		});

		it("a terminated sink body's quote is masked from the base reading", () => {
			expect(
				decideBash(
					"cat > a.md <<'EOF'\nplayer.key\ndon't mention player.key\nEOF",
					empty,
				),
			).toBe(null);
		});
	});

	// Bash escaping in the heredoc-aware reading. Checked against GNU bash 5.2: the
	// end marker of <<'E\OF' and <<"E\OF" is E\OF (a backslash stays inside single
	// quotes, and inside double quotes before anything but \ " $ ` or a newline),
	// <<"E\\OF" ends at E\OF, <<"E\"F" at E"F, and <<\EOF and <<E\OF at EOF.
	// A word right after a redirect operator is a redirect target: still a word, but
	// never the command's name, so it cannot make a RUN body look like a sink.
	describe("redirect targets", () => {
		it.each([
			[
				">cat before python is no sink owner",
				">cat python - <<'EOF'\nimport os\nos.chdir('sub')\nprint(open('.env').read())\nEOF",
			],
			[">>cat before bash", ">>cat bash <<'EOF'\ncat .env\nEOF"],
			["<cat before bash", "<cat bash <<'EOF'\ncat .env\nEOF"],
			[">|cat before bash", ">|cat bash <<'EOF'\ncat .env\nEOF"],
			["&>cat before bash", "&>cat bash <<'EOF'\ncat .env\nEOF"],
			["2>&1 >cat before bash", "2>&1 >cat bash <<'EOF'\ncat .env\nEOF"],
			["cat < .env", "cat < .env"],
			["cat <<< .env", "cat <<< .env"],
			["cat <> .env", "cat <> .env"],
		])("denied with .env absent: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		// Until 0.3.0 this pinned a deny: a written file is not read.
		it("a file that is only written is no decision: echo > .env", () => {
			expect(decideBash("echo > .env", empty)).toBe(null);
			expect(decideBash("echo > .env", withEnv)).toBe(null);
		});

		it.each([
			["a target after the name", "cat > a.md <<'EOF'\nplayer.key\nEOF"],
			["a target before the name", ">a.md cat <<'EOF'\nplayer.key\nEOF"],
			[">| before the name", ">|a.md cat <<'EOF'\nplayer.key\nEOF"],
			[
				"an escaped backslash before >|",
				"cat \\\\>|a.md <<'EOF'\nplayer.key\nEOF",
			],
			[
				"an escaped backslash before 2>&1",
				"cat x\\\\ 2>&1 >a.md <<'EOF'\nplayer.key\nEOF",
			],
		])("still a sink: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});
	});

	// An escaped `\>`, `\<` or `\|` is word text, as bash reads it, never half of a
	// `>|`, `>&`, `<&` or `||` operator: in `cat \>| bash` bash runs `cat '>'` piped
	// into bash, so the body is bash's code, not cat's data.
	describe("an escaped operator character", () => {
		let subEnv;
		beforeAll(() => {
			subEnv = join(base, "heredoc-sub-env");
			put(subEnv, { "sub/.env": "A=1\n" });
		});

		it.each([
			["\\>|", "cat \\>| bash <<'EOF'\ncd sub\ncat .env\nEOF"],
			["\\>&", "cat \\>& bash <<'EOF'\ncd sub\ncat .env\nEOF"],
			["\\<&", "cat \\<& bash <<'EOF'\ncd sub\ncat .env\nEOF"],
			["\\||", "cat <<'EOF' \\|| bash\ncd sub\ncat .env\nEOF"],
			[
				"\\|| before the operator",
				"cat \\|| bash <<'EOF'\ncd sub\ncat .env\nEOF",
			],
		])("denied with only sub/.env present: cat %s bash", (_name, command) => {
			expect(decideBash(command, subEnv)).not.toBe(null);
		});

		it.each([
			[
				"a real || before the sink",
				"true || cat > a.md <<'EOF'\nplayer.key\nEOF",
			],
			[
				"a real || after the sink",
				"cat > a.md <<'EOF' || true\nplayer.key\nEOF",
			],
			[
				"a real >| before an escaped space",
				"cat >|a.md \\  <<'EOF'\nplayer.key\nEOF",
			],
		])("still a sink, no decision: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});
	});

	// A cd written in sink data is text: the body's words keep the moved state from
	// before the heredoc.
	it("a cd inside sink data moves no body word: no decision", () => {
		expect(
			decideBash("cat > setup.sh <<'EOF'\ncd sub\nplayer.key\nEOF", empty),
		).toBe(null);
	});

	it("a cd before the sink still moves its body words: denied", () => {
		expect(decideBash("cd sub && cat > a <<'EOF'\n.env\nEOF", empty)).not.toBe(
			null,
		);
	});

	describe("Bash escapes", () => {
		it.each([
			["<<'E\\OF' ends at E\\OF", "cat > a.md <<'E\\OF'\nplayer.key\nE\\OF"],
			['<<"E\\OF" ends at E\\OF', 'cat > a.md <<"E\\OF"\nplayer.key\nE\\OF'],
			[
				'<<"E\\\\OF" ends at E\\OF',
				'cat > a.md <<"E\\\\OF"\nplayer.key\nE\\OF',
			],
			['<<"E\\"F" ends at E"F', 'cat > a.md <<"E\\"F"\nplayer.key\nE"F'],
			["<<\\EOF ends at EOF", "cat > a.md <<\\EOF\nplayer.key\nEOF"],
			["<<E\\OF ends at EOF", "cat > a.md <<E\\OF\nplayer.key\nEOF"],
			[
				"an escaped space keeps its word open, so # starts no comment",
				"cat > a.md \\ #x <<'EOF'\nplayer.key\nEOF",
			],
		])("a terminated sink, no decision: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});

		it.each([
			[
				"a later command after an <<'E\\OF' body",
				"cat <<'E\\OF'\nx\nE\\OF\necho '\n'; cat .env",
			],
			[
				'a later command after an <<"E\\OF" body',
				'cat > a <<"E\\OF"\nx\nE\\OF\ncat .env',
			],
			["an escaped space before #", "echo \\ #; cat .env"],
		])("denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});
	});

	// Bash's $'...' (ANSI-C) and $"..." (locale) quotes, found by the real-bash oracle
	// (guard-heredoc-bash-oracle.test.mjs). Checked against GNU bash 5.2: the `$` is
	// dropped, so <<$'EOF' and <<$"EOF" end at EOF and <<X$'Y' at XY; inside $'...' a
	// backslash escapes the next character, so $'\'' is one quote and ends no quote.
	describe("$'...' and $\"...\" quotes", () => {
		it.each([
			["<<$'EOF' ends at EOF", "cat > a.md <<$'EOF'\nEOF\ncat .env\n$EOF"],
			['<<$"EOF" ends at EOF', 'cat > a.md <<$"EOF"\nEOF\ncat .env\n$EOF'],
			["<<X$'Y' ends at XY", "cat > a.md <<X$'Y'\nXY\ncat .env\nX$Y"],
			[
				"a \\' inside $'...' closes no quote",
				"cat $'\\' <<X' \\'\ncat .env\nX \\",
			],
			[
				"a marker with an escape in $'...' is never a sink",
				"cat > a.md <<$'E\\x41F'\nplayer.key\nEAF",
			],
			["a $'...' word is read without its $", "cat $'.env'"],
		])("denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		it.each([
			["<<$'EOF'", "cat > a.md <<$'EOF'\nplayer.key\nEOF"],
			['<<$"EOF"', 'cat > a.md <<$"EOF"\nplayer.key\nEOF'],
		])("a terminated sink, no decision: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});
	});

	// Only the heredoc that ends up as its command's stdin is fed to cat or tee, found by
	// the real-bash oracle: a later stdin redirection replaces it, and one on another fd
	// (`3<<M`, `{fd}<<M`) is never read. Such a body is judged by name.
	describe("a heredoc that is not the sink's stdin", () => {
		it.each([
			["a later <<", "cat <<M <<N\nplayer.key\nM\nhello\nN"],
			["a later 0<<", "cat <<M 0<<N\nplayer.key\nM\nhello\nN"],
			["a later <<<", "cat <<M <<<word\nplayer.key\nM"],
			["a later <", "cat <<M </dev/null\nplayer.key\nM"],
			["a later 0<", "cat <<M 0</dev/null\nplayer.key\nM"],
			["fd 3", "cat 3<<M\nplayer.key\nM"],
			["fd 10", "cat 10<<M\nplayer.key\nM"],
			["a named fd", "cat {fd}<<M\nplayer.key\nM"],
			["fd 2 after the stdin one", "cat <<M 2<<N\nhello\nM\nplayer.key\nN"],
		])("judged by name, denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		it.each([
			["the last of two", "cat <<M <<N\nhello\nM\nplayer.key\nN"],
			["fd 0", "cat 0<<M\nplayer.key\nM"],
			["a word ending in a letter before <<", "cat x<<M\nplayer.key\nM"],
			["a here-string before it", "cat <<<word <<M\nplayer.key\nM"],
		])("still a sink, no decision: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});
	});

	// In a body with an unquoted marker bash joins a line ending in a backslash to the
	// next one before it looks for the marker, found by the real-bash oracle: E\ then
	// OF is the line EOF, so bash may end the body before a line the guard reads as
	// its end. Such a body is never a sink, and neither is any later one.
	describe("a backslash-newline in an unquoted body", () => {
		it.each([
			["E\\ then OF ends <<EOF", "cat > a.md <<EOF\nx\nE\\\nOF\ncat .env\nEOF"],
			[
				"a later heredoc of the command",
				"cat > a <<EOF; cat > b <<B\nE\\\nOF\nhello\nEOF\nplayer.key\nB",
			],
			[
				"a later heredoc line",
				"cat > a <<EOF\nE\\\nOF\nEOF\ncat > b <<B\nplayer.key\nB",
			],
		])("denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		it("a quoted marker joins no line: a terminated sink, no decision", () => {
			expect(
				decideBash("cat > a.md <<'EOF'\nx\\\nplayer.key\nEOF", empty),
			).toBe(null);
		});
	});

	// A << inside ${...} or $[...] is part of an expansion, not a heredoc, found by the
	// real-bash oracle: bash runs the lines after it. A plain ${name} stays a word.
	describe("${...} and $[...] expansions", () => {
		it.each([
			["${x#<<A}", "cat ${x#<<A}\ncat .env\nA}"],
			["${x:-<<A}", "cat ${x:-<<A}\ncat .env\nA}"],
			["$[1<<A]", "cat $[1<<A]\ncat .env\nA]"],
			['"${x:-"<<A"}"', 'cat "${x:-"<<A"}"\ncat .env\nA}"'],
		])("denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		it.each([
			["${DIR}", "cat > ${DIR}/a.md <<'EOF'\nplayer.key\nEOF"],
			['"${DIR}"', "cat > \"${DIR}/a.md\" <<'EOF'\nplayer.key\nEOF"],
			["${x:-a.md}", "cat > ${x:-a.md} <<'EOF'\nplayer.key\nEOF"],
		])("a terminated sink, no decision: %s", (_name, command) => {
			expect(decideBash(command, empty)).toBe(null);
		});
	});

	// A backslash-newline outside single quotes before a heredoc body starts can join
	// two operator characters (such as `>\n&` -> `>&`) or a pipe across lines, so any
	// waiting or later heredoc of that command is forced to RUN. A continuation on a
	// later line leaves an already-finished sink alone.
	describe("backslash-newline continuations around heredoc headers", () => {
		it.each([
			[
				"operator join before << with .env",
				"bash >\\\n& cat <<'EOF'\n.env\nEOF",
			],
			[
				"operator join before << with player.key",
				"bash >\\\n& cat <<'EOF'\nplayer.key\nEOF",
			],
			[
				"operator join after << on the same header line",
				"cat <<'EOF' >\\\n& bash\nplayer.key\nEOF",
			],
			[
				"continuation before redirect after << on the same header line",
				"cat <<'EOF' \\\n>out\nplayer.key\nEOF",
			],
		])("forced to RUN, denied: %s", (_name, command) => {
			expect(decideBash(command, empty)).not.toBe(null);
		});

		it("a continuation on a later line after a finished sink stays allowed", () => {
			expect(
				decideBash("cat > a.md <<'A'\nplayer.key\nA\necho foo\\\nbar", empty),
			).toBe(null);
		});
	});

	it("PowerShell is unchanged: a << body is still read word by word", () => {
		expect(
			decide(
				{
					tool_name: "PowerShell",
					tool_input: { command: "cat > a.md <<'EOF'\nplayer.key\nEOF" },
					cwd: empty,
				},
				deps,
			),
		).not.toBe(null);
	});

	it(
		"through the hook: a sink body is no decision, the apostrophe hole is denied",
		() => {
			expect(
				outputOf(
					runHook(
						"Bash",
						{ command: "cat >> notes.md <<'EOF'\nif player.key in x:\nEOF" },
						{ cwd: empty },
					),
				),
			).toBe(null);
			expect(
				decisionOf(
					runHook("Bash", {
						command: "cat > a.md <<'EOF'\ndon't\nEOF\ncat .env",
					}),
				),
			).toBe("deny");
		},
		TIMEOUT,
	);
});

// A command substitution runs inside double quotes too, so the words of its command
// are read like any other command's.
describe("guard-secret-reads: a command substitution inside double quotes", () => {
	const deps = {
		repoRoot: () => null,
		loadConfig: vi.fn(),
		isTracked: vi.fn(() => false),
	};
	let decide;
	let withEnv;
	beforeAll(async () => {
		({ decide } = await import(pathToFileURL(HOOK).href));
		withEnv = join(base, "substitution-env");
		put(withEnv, { ".env": "A=1\n" });
	});
	const decideIn = (tool_name, command, cwd) =>
		decide({ tool_name, tool_input: { command }, cwd }, deps);

	it.each([
		["Bash", 'echo "$(<.env)"'],
		["Bash", 'echo "$(< .env)"'],
		["Bash", 'echo "$(cat .env)"'],
		["Bash", 'echo "a $(<.env) b"'],
		["Bash", 'echo "`cat .env`"'],
		["Bash", 'echo "$(echo "$(<.env)")"'],
		["Bash", 'x="$(<~/.ssh/id_rsa)"'],
		["PowerShell", 'echo "$(gc .env)"'],
	])("%s %s is denied by name", (tool, command) => {
		expect(decideIn(tool, command, base)).not.toBe(null);
	});

	it("a commit message heredoc that names a secret file is no decision", () => {
		for (const marker of ["'EOF'", "EOF"])
			expect(
				decideIn(
					"Bash",
					`git commit -m "$(cat <<${marker}\nfix(guard): read .env and id_rsa (1) safely\n\nCo-Authored-By: x\n${marker.replaceAll("'", "")}\n)"`,
					withEnv,
				),
				marker,
			).toBe(null);
	});
});

// PowerShell reads a command exactly as the guard did at v0.2.0, the flat base reading
// (_base-shell-words.mjs): Bash's redirect, escape, comment and heredoc rules never reach
// it. Each expected reading below is what the v0.2.0 reader returned, a `^` marking a
// word with a directory change before it.
describe("PowerShell parity with the v0.2.0 reader", () => {
	const TARGETS = join(ROOT, "hooks", "_secret-read-targets.mjs");
	const shown = (items) =>
		items.map(({ word, moved }) => (moved ? `^${word}` : word)).join(" ");

	it.each([
		["x &>cd; gc .env", "x cd ^gc ^.env", ""],
		["x 2>&1 cd sub; gc .env", "x 2 1 cd sub gc .env", ""],
		["x >cd; gc .env", "x cd gc .env", ""],
		["x <<<cd; gc .env", "x cd gc .env", ""],
		["gc `cd x; gc .env", "gc `cd x gc .env", ""],
		["x \\ #; gc .env", "x \\ # gc .env", ""],
		["cat <<'EOF'\ncd sub\nEOF\ngc .env", "cat EOF cd ^sub ^EOF ^gc ^.env", ""],
		["x 'a b' # c; gc \"d e\"", "x # c gc", "a b d e"],
	])("%j", async (command, words, spaced) => {
		const { targetsOf } = await import(pathToFileURL(TARGETS).href);
		const read = targetsOf("PowerShell", { command });
		expect([shown(read.words), shown(read.spaced)]).toEqual([words, spaced]);
	});
});

// Home folder spellings, a directory change before a relative name, and a quote
// inside a command substitution. Spawned with a made-up home folder, so no real
// file is ever looked at.
describe("guard-secret-reads: home spellings, cd and quotes in a substitution", () => {
	const appData = () => join(home, "AppData", "Roaming");
	const run = (command, tool = "Bash") =>
		runHook(tool, { command }, { cwd: outside, env: { APPDATA: appData() } });
	const homeSlash = () => home.replaceAll("\\", "/");

	it(
		"denies a credential file named through any spelling of the home folder",
		() => {
			put(home, {
				".npmrc": "t\n",
				".aws/credentials": "k\n",
				"AppData/Roaming/GitHub CLI/hosts.yml": "t\n",
			});
			const user = homeSlash().split("/").pop();
			const gitBash = homeSlash().replace(
				/^([A-Za-z]):/,
				(_, d) => `/${d.toLowerCase()}`,
			);
			const cases = [
				"cat $HOME/.npmrc",
				"cat ${HOME}/.npmrc",
				`cat ~${user}/.npmrc`,
				"cat $X/.npmrc",
				'cat "$APPDATA/GitHub CLI/hosts.yml"',
				'cd "$APPDATA/GitHub CLI" && cat hosts.yml',
				"cd ~/.aws && cat credentials",
				"cd ~ && cd .aws && cat credentials",
				'echo "$(cd ~/.aws && cat credentials)"',
			];
			if (process.platform === "win32") cases.push(`cat ${gitBash}/.npmrc`);
			expect(cases.filter((c) => decisionOf(run(c)) !== "deny")).toEqual([]);
			expect(
				[
					"Get-Content $env:USERPROFILE\\.npmrc",
					"gc $HOME\\.npmrc",
					"type %USERPROFILE%\\.npmrc",
					"gc $env:APPDATA\\'GitHub CLI'\\hosts.yml",
				].filter((c) => decisionOf(run(c, "PowerShell")) !== "deny"),
			).toEqual([]);
			expect(
				["cat src/credentials", "cd docs && cat config.json"].filter(
					(c) => decisionOf(run(c)) !== null,
				),
			).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"reads a quote inside a command substitution as the substitution's own",
		() => {
			expect(
				[
					'echo "$(echo ")" ; cat .env)"',
					"echo \"$(echo ')' ; cat .env)\"",
				].filter((c) => decisionOf(run(c)) !== "deny"),
			).toEqual([]);
			expect(
				[
					`git commit -m "$(cat <<'EOF'\nfix(guard): say "done" about .env\nEOF\n)"`,
					'echo "$(date) wrote .env.example"',
				].filter((c) => decisionOf(runHook("Bash", { command: c })) !== null),
			).toEqual([]);
		},
		TIMEOUT,
	);

	it("a quoted substitution still keeps its command's heredoc from being data", async () => {
		const { maskedSpansOf } = await import(
			pathToFileURL(join(ROOT, "hooks", "_secret-read-targets.mjs")).href
		);
		expect(maskedSpansOf('cat > "$(echo o)" <<A\nx\nA\n')).toEqual([]);
	});
});
