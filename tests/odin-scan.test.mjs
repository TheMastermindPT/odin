// tests/odin-scan.test.mjs — `odin scan`, the secrets / PII gate. A judging command with
// exactly one mode: `--range <A..B | A...B>` (only the lines the range adds), `--all`
// (the blobs tracked at HEAD) or `--staged` (the index, never the working tree). A
// finding is `{ file, line, rule_id, suppressed }` and the matched value never appears
// in any output. Verdict, first match wins: broken (exit 2) > an unsuppressed real
// finding (changes-required, exit 1) > an unreadable or too-large blob (uncertain) >
// acceptable. Repositories are built per test; the command runs in-process (runCli,
// what bin/odin calls) and through the real bin/odin where the output streams matter.
// Every fake token is built at run time from parts, never written here literally.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);

const fake = (...parts) => parts.join("");
const GH = fake("gh", "p_", "x".repeat(36));
const AWS = fake("AK", "IA", "ABCDEFGHIJKLMNOP");
const PEM = fake("-----BEGIN ", "RSA PRIVATE", " KEY-----");
const ANT = fake("sk-", "ant-", "api03-", "a".repeat(30));
const HOME = ["C:", "Users", "alice", "notes"].join("\\");
const NEUTRAL_HOME = ["C:", "Users", "runneradmin", "notes"].join("\\");
const TERM = fake("Acme", "-Internal");

const dirs = [];
beforeEach(() => vi.stubEnv("ODIN_PRIVATE_TERMS", ""));
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-scan-"));
	dirs.push(dir);
	return dir;
};

/** A fresh repository on `main` (one commit unless `unborn`), CRLF kept as written. */
const repo = (options) => {
	const dir = initRepo(join(tempDir(), "repo"), options);
	git(dir, "config", "core.autocrlf", "false");
	git(dir, "config", "core.safecrlf", "false");
	return dir;
};

const put = (dir, files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
};

/** Writes `files`, stages everything and commits; returns the new HEAD. */
const commit = (dir, files = {}, message = "change") => {
	put(dir, files);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "--allow-empty", "-m", message);
	return git(dir, "rev-parse", "HEAD");
};

/** A blob holding `text`, written to the object store; its oid. */
const blobOf = (dir, text) =>
	spawnSync("git", ["hash-object", "-w", "--stdin"], {
		cwd: dir,
		encoding: "utf-8",
		input: text,
	}).stdout.trim();

const scan = (dir, ...args) => {
	const { text, exitCode } = runCli(["scan", ...args], { cwd: dir });
	return { text, exitCode, envelope: JSON.parse(text) };
};

const findingsOf = (result) => result.envelope.data.findings;
const finding = (file, line, rule_id, suppressed = false) => ({
	file,
	line,
	rule_id,
	suppressed,
});

describe("odin scan --range", () => {
	it(
		"a GitHub token the range adds is a changes-required finding, and the token is in no output",
		() => {
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			commit(dir, { "src/app.js": `const a = 1;\nconst t = "${GH}";\n` });
			const result = scan(dir, "--range", `${base}..HEAD`);
			expect(result.exitCode).toBe(1);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([
				finding("src/app.js", 2, "github-token"),
			]);
			expect(result.text).not.toContain(GH);
			expect(result.text).not.toContain("const t");

			const cli = runOdin(["scan", "--range", `${base}...HEAD`], dir);
			expect(cli.status).toBe(1);
			expect(cli.json().data).toMatchObject({
				findings: [finding("src/app.js", 2, "github-token")],
			});
			for (const stream of [cli.stdout, cli.stderr]) {
				expect(stream).not.toContain(GH);
				expect(stream).not.toContain(GH.slice(4, 20));
			}
		},
		TIMEOUT,
	);

	it(
		"a token in a file the range does not touch: --range gives nothing, --all finds it",
		() => {
			const dir = repo();
			const base = commit(dir, { "old.txt": `key ${GH}\n` });
			commit(dir, { "other.txt": "hello\n" });
			const ranged = scan(dir, "--range", `${base}..HEAD`);
			expect(ranged.exitCode).toBe(0);
			expect(ranged.envelope.verdict).toBe("acceptable");
			expect(findingsOf(ranged)).toEqual([]);
			const all = scan(dir, "--all");
			expect(all.envelope.verdict).toBe("changes-required");
			expect(findingsOf(all)).toEqual([finding("old.txt", 1, "github-token")]);
		},
		TIMEOUT,
	);

	it(
		"a token on a line the range deletes is not reported",
		() => {
			const dir = repo();
			const base = commit(dir, { "a.txt": `one\nkey ${GH}\nthree\n` });
			commit(dir, { "a.txt": "one\nthree\n" });
			const result = scan(dir, "--range", `${base}..HEAD`);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"line numbers are the new file's, with CRLF and on a multi-hunk diff",
		() => {
			const dir = repo();
			const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
			const base = commit(dir, {
				"multi.txt": `${lines.join("\n")}\n`,
				"crlf.txt": "a\r\nb\r\n",
			});
			// hunk 1 deletes lines 2-4; hunk 2 adds a token after old line 15
			const next = [
				lines[0],
				...lines.slice(4, 15),
				`key ${AWS}`,
				...lines.slice(15),
			];
			commit(dir, {
				"multi.txt": `${next.join("\n")}\n`,
				"crlf.txt": `a\r\nb\r\nkey ${GH}\r\n`,
			});
			const result = scan(dir, "--range", `${base}..HEAD`);
			expect(next.indexOf(`key ${AWS}`) + 1).toBe(13);
			expect(findingsOf(result)).toEqual([
				finding("crlf.txt", 3, "github-token"),
				finding("multi.txt", 13, "aws-access-key-id"),
			]);
		},
		TIMEOUT,
	);

	it(
		"a link replaced by a file holding its target text is scanned whole: the link blob is no baseline",
		() => {
			const dir = repo();
			const blob = blobOf(dir, `key ${GH}`);
			git(dir, "update-index", "--add", "--cacheinfo", `120000,${blob},x`);
			git(dir, "commit", "-q", "-m", "link");
			const base = git(dir, "rev-parse", "HEAD");
			git(dir, "update-index", "--cacheinfo", `100644,${blob},x`);
			git(dir, "commit", "-q", "-m", "file");
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([
				finding("x", 1, "github-token"),
			]);
		},
		TIMEOUT,
	);

	it(
		"diff.interHunkContext never fuses two added hunks over an unchanged secret line",
		() => {
			const dir = repo();
			git(dir, "config", "diff.interHunkContext", "10");
			const base = commit(dir, {
				"a.txt": `one\ntwo\nkey ${GH}\nfour\nfive\n`,
			});
			commit(dir, {
				"a.txt": `one\nadded 1\ntwo\nkey ${GH}\nfour\nadded 2\nfive\n`,
			});
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"one line with a GitHub token and an AWS key is two findings; an Anthropic key is anthropic-key only",
		() => {
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			commit(dir, { "k.txt": `${GH} ${AWS}\n${ANT}\n` });
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([
				finding("k.txt", 1, "aws-access-key-id"),
				finding("k.txt", 1, "github-token"),
				finding("k.txt", 2, "anthropic-key"),
			]);
		},
		TIMEOUT,
	);
});

describe("tracked env files", () => {
	it(
		"a tracked .env is flagged; .env.example and .env.dist are not",
		() => {
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			commit(dir, {
				".env": "PORT=3000\n",
				".env.example": "PORT=\n",
				".env.dist": "PORT=\n",
				"config/app.env.example": "X=\n",
			});
			const result = scan(dir, "--range", `${base}..HEAD`);
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([
				finding(".env", null, "tracked-env-file"),
			]);
		},
		TIMEOUT,
	);

	it(
		"deleting a .env is fine; an empty added .env and a rename to .env are flagged",
		() => {
			const dir = repo();
			const base = commit(dir, {
				"old/.env": "A=1\n",
				"settings.txt": "some settings\nmore settings\n",
			});
			rmSync(join(dir, "old/.env"));
			git(dir, "mv", "settings.txt", ".env");
			commit(dir, { "empty/.env": "" });
			const result = scan(dir, "--range", `${base}..HEAD`);
			expect(findingsOf(result)).toEqual([
				finding(".env", null, "tracked-env-file"),
				finding("empty/.env", null, "tracked-env-file"),
			]);
		},
		TIMEOUT,
	);

	it(
		"a tracked .env's added lines are still scanned for the other rules",
		() => {
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			commit(dir, { ".env": `TOKEN=${GH}\n` });
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([
				finding(".env", null, "tracked-env-file"),
				finding(".env", 1, "github-token"),
			]);
		},
		TIMEOUT,
	);
});

describe("tracked env links", () => {
	// A link's blob is its target path, so it is never read: the target here holds a
	// token that would be a github-token finding if it were.
	const addLink = (dir, path) => {
		const target = blobOf(dir, `${GH}`);
		git(
			dir,
			"update-index",
			"--add",
			"--cacheinfo",
			`120000,${target},${path}`,
		);
	};

	it(
		"a link named .env is a tracked-env-file in --range, --all and --staged; its blob is never read",
		() => {
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			addLink(dir, ".env");
			addLink(dir, "notes-link");
			const staged = scan(dir, "--staged");
			expect(findingsOf(staged)).toEqual([
				finding(".env", null, "tracked-env-file"),
			]);
			git(dir, "commit", "-q", "-m", "links");
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([
				finding(".env", null, "tracked-env-file"),
			]);
			const all = scan(dir, "--all");
			expect(findingsOf(all)).toEqual([
				finding(".env", null, "tracked-env-file"),
			]);
			expect(all.envelope.verdict).toBe("changes-required");
		},
		TIMEOUT,
	);

	it(
		"deleting a link named .env is no finding",
		() => {
			const dir = repo();
			addLink(dir, "config/.env.local");
			git(dir, "commit", "-q", "-m", "link");
			const base = git(dir, "rev-parse", "HEAD");
			git(dir, "rm", "-q", "--cached", "config/.env.local");
			git(dir, "commit", "-q", "-m", "unlink");
			expect(findingsOf(scan(dir, "--range", `${base}..HEAD`))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("the allowlist in .odin/config.json", () => {
	const config = (dir, allow) =>
		put(dir, {
			".odin/config.json": JSON.stringify({ version: 1, secrets: { allow } }),
		});

	it(
		"an allowed PEM key is listed suppressed and reads acceptable",
		() => {
			const dir = repo();
			commit(dir, { "fixtures/key.pem": `${PEM}\nAAAA\n` });
			config(dir, [
				{ path: "fixtures/**", rule_id: "private-key", reason: "test key" },
			]);
			const result = scan(dir, "--all");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([
				finding("fixtures/key.pem", 1, "private-key", true),
			]);
			expect(result.envelope.data.counts).toEqual({
				findings: 1,
				suppressed: 1,
				unchecked: 0,
				non_blocking: 0,
			});
		},
		TIMEOUT,
	);

	it.each([
		[
			"an empty reason",
			{ path: "fixtures/**", rule_id: "private-key", reason: "  " },
		],
		[
			"rule_id unreadable",
			{ path: "fixtures/**", rule_id: "unreadable", reason: "x" },
		],
		[
			"rule_id too-large",
			{ path: "fixtures/**", rule_id: "too-large", reason: "x" },
		],
		[
			"a typo'd rule_id",
			{ path: "fixtures/**", rule_id: "privat-key", reason: "x" },
		],
		["a bad glob", { path: "/abs/**", rule_id: "private-key", reason: "x" }],
	])(
		"%s is a broken config",
		(_, entry) => {
			const dir = repo();
			config(dir, [entry]);
			const result = scan(dir, "--all");
			expect(result.exitCode).toBe(2);
			expect(result.envelope).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
			expect(result.envelope.summary).toMatch(/^\.odin\/config\.json: secrets/);
		},
		TIMEOUT,
	);

	it(
		"a secret pasted into a bad config entry, or into broken JSON, is never echoed",
		() => {
			const dir = repo();
			config(dir, [{ path: GH, rule_id: GH, reason: GH, [GH]: GH }]);
			const bad = scan(dir, "--all");
			expect(bad.exitCode).toBe(2);
			expect(bad.text).not.toContain(GH.slice(0, 12));
			put(dir, { ".odin/config.json": `{ "version": 1, "x": ${GH} }` });
			const notJson = scan(dir, "--all");
			expect(notJson.exitCode).toBe(2);
			expect(notJson.text).not.toContain(GH.slice(0, 6));
		},
		TIMEOUT,
	);

	it(
		"an allow entry for another path or rule suppresses nothing",
		() => {
			const dir = repo();
			commit(dir, { "fixtures/key.pem": `${PEM}\n` });
			config(dir, [
				{ path: "other/**", rule_id: "private-key", reason: "x" },
				{ path: "fixtures/**", rule_id: "github-token", reason: "x" },
			]);
			const result = scan(dir, "--all");
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([
				finding("fixtures/key.pem", 1, "private-key"),
			]);
		},
		TIMEOUT,
	);
});

describe("personal paths and private terms", () => {
	it(
		"a home-folder path in a doc is personal-path; a neutral one is not",
		() => {
			const dir = repo();
			commit(dir, {
				"docs/a.md": `ok\nsee ${HOME}\n`,
				"docs/b.md": `see ${NEUTRAL_HOME}\n`,
			});
			expect(findingsOf(scan(dir, "--all"))).toEqual([
				finding("docs/a.md", 2, "personal-path"),
			]);
		},
		TIMEOUT,
	);

	it(
		"a private term is private-term and never echoed",
		() => {
			const dir = repo();
			const terms = join(tempDir(), "terms.txt");
			writeFileSync(terms, `# comment\n\n${TERM}\n`);
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			commit(dir, { "notes.md": `for ${TERM.toLowerCase()} only\n` });
			const result = scan(dir, "--all");
			expect(findingsOf(result)).toEqual([
				finding("notes.md", 1, "private-term"),
			]);
			expect(result.text.toLowerCase()).not.toContain(TERM.toLowerCase());
		},
		TIMEOUT,
	);

	it(
		"an unreadable ODIN_PRIVATE_TERMS (missing, a folder) is broken",
		() => {
			const dir = repo();
			for (const path of [join(tempDir(), "missing.txt"), tempDir()]) {
				vi.stubEnv("ODIN_PRIVATE_TERMS", path);
				const result = scan(dir, "--all");
				expect(result.exitCode).toBe(2);
				expect(result.envelope).toMatchObject({
					verdict: "broken",
					data: null,
				});
				expect(result.envelope.summary).toMatch(/ODIN_PRIVATE_TERMS/);
			}
		},
		TIMEOUT,
	);
});

describe("blobs that cannot be checked", () => {
	it(
		"a missing object is unreadable and uncertain; a real finding still wins",
		() => {
			const dir = repo();
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`100644,${"1".repeat(40)},ghost.txt`,
			);
			const result = scan(dir, "--staged");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(findingsOf(result)).toEqual([
				finding("ghost.txt", null, "unreadable"),
			]);
			put(dir, { "t.txt": `${GH}\n` });
			git(dir, "add", "t.txt");
			const both = scan(dir, "--staged");
			expect(both.exitCode).toBe(1);
			expect(both.envelope.verdict).toBe("changes-required");
		},
		TIMEOUT,
	);

	it(
		"a 50 MiB text file is too-large and uncertain, without reading it",
		() => {
			const dir = repo();
			commit(dir, { "big.txt": `${GH}\n`.repeat(1_300_000) });
			const result = scan(dir, "--all");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("uncertain");
			expect(findingsOf(result)).toEqual([
				finding("big.txt", null, "too-large"),
			]);
			expect(result.envelope.data.counts.unchecked).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a binary PNG is skipped and counted, even with a token inside",
		() => {
			const dir = repo();
			const png = Buffer.concat([
				Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]),
				Buffer.from(`\n${GH}\n`),
			]);
			commit(dir, { "img/logo.png": png });
			const result = scan(dir, "--all");
			expect(result.envelope.verdict).toBe("acceptable");
			expect(findingsOf(result)).toEqual([]);
			expect(result.envelope.data.binary_skipped).toBe(1);
		},
		TIMEOUT,
	);
});

describe("odin scan --all", () => {
	it(
		"a token inside .odin/evidence/ is found",
		() => {
			const dir = repo();
			commit(dir, { ".odin/evidence/run.log": `out ${GH}\n` });
			expect(findingsOf(scan(dir, "--all"))).toEqual([
				finding(".odin/evidence/run.log", 1, "github-token"),
			]);
		},
		TIMEOUT,
	);

	it(
		"reads HEAD, never the working tree",
		() => {
			const dir = repo();
			commit(dir, { "a.txt": "clean\n" });
			put(dir, { "a.txt": `${GH}\n`, "new.txt": `${GH}\n` });
			expect(scan(dir, "--all").envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"an unborn HEAD is acceptable with 0 files",
		() => {
			const dir = repo({ unborn: true });
			put(dir, { "a.txt": `${GH}\n` });
			git(dir, "add", "a.txt");
			const result = scan(dir, "--all");
			expect(result.exitCode).toBe(0);
			expect(result.envelope.verdict).toBe("acceptable");
			expect(result.envelope.data.files).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a submodule is skipped and a symlink is never followed",
		() => {
			const dir = repo();
			const head = git(dir, "rev-parse", "HEAD");
			const target = blobOf(dir, `${GH}`);
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`160000,${head},sub`,
				"--cacheinfo",
				`120000,${target},link`,
			);
			git(dir, "commit", "-q", "-m", "links");
			try {
				symlinkSync("a.txt", join(dir, "real-link"));
				put(dir, { "a.txt": `${GH}\n` });
				git(dir, "add", "real-link");
				git(dir, "commit", "-q", "-m", "real link");
			} catch {
				// no symlink privilege here: the index-built link above still covers it
			}
			const result = scan(dir, "--all");
			expect(findingsOf(result)).toEqual([]);
			expect(result.envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);
});

describe("odin scan --staged", () => {
	it(
		"a secret staged and then removed on disk only is still found",
		() => {
			const dir = repo();
			put(dir, { "s.txt": `a\n${GH}\n` });
			git(dir, "add", "s.txt");
			put(dir, { "s.txt": "a\n" });
			expect(findingsOf(scan(dir, "--staged"))).toEqual([
				finding("s.txt", 2, "github-token"),
			]);
		},
		TIMEOUT,
	);

	it(
		"works on an unborn HEAD, against the empty tree",
		() => {
			const dir = repo({ unborn: true });
			put(dir, { "s.txt": `${GH}\n` });
			git(dir, "add", "s.txt");
			const result = scan(dir, "--staged");
			expect(result.envelope.verdict).toBe("changes-required");
			expect(findingsOf(result)).toEqual([finding("s.txt", 1, "github-token")]);
		},
		TIMEOUT,
	);

	it(
		"only the staged lines are scanned, not the lines already at HEAD",
		() => {
			const dir = repo();
			commit(dir, { "s.txt": `${GH}\n` });
			put(dir, { "s.txt": `${GH}\nmore\n` });
			git(dir, "add", "s.txt");
			expect(scan(dir, "--staged").envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);
});

describe("calls that cannot run", () => {
	it.each([
		["no mode", []],
		["two modes", ["--all", "--staged"]],
		["a range and --all", ["--range", "HEAD..HEAD", "--all"]],
		["a typo'd mode", ["--alll"]],
		["a stray argument", ["--all", "extra"]],
		["a range with a leading -", ["--range=-x..HEAD"]],
		["a range with a leading - on its far side", ["--range=HEAD..-x"]],
		["a range value that looks like an option", ["--range", "--all"]],
		["a single revision", ["--range", "HEAD"]],
		["an unknown revision", ["--range", "nope..HEAD"]],
	])(
		"%s is broken, exit 2",
		(_, args) => {
			const dir = repo();
			const result = scan(dir, ...args);
			expect(result.exitCode).toBe(2);
			expect(result.envelope).toMatchObject({
				status: "broken",
				verdict: "broken",
				data: null,
			});
		},
		TIMEOUT,
	);

	it(
		"outside a repository is broken",
		() => {
			const result = scan(tempDir(), "--all");
			expect(result.exitCode).toBe(2);
		},
		TIMEOUT,
	);
});

describe("odin scan --schema", () => {
	it(
		"validates every kind of envelope, and the help lists scan",
		() => {
			const schemaRun = runOdin(["scan", "--schema"]);
			expect(schemaRun.status).toBe(0);
			const schema = schemaRun.json();
			const dir = repo();
			const base = git(dir, "rev-parse", "HEAD");
			const acceptable = scan(dir, "--all").envelope;
			commit(dir, { "k.txt": `${GH}\n` });
			const changes = scan(dir, "--range", `${base}..HEAD`).envelope;
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`100644,${"2".repeat(40)},ghost.txt`,
			);
			const uncertain = scan(dir, "--staged").envelope;
			const broken = scan(dir).envelope;
			expect(
				[acceptable, changes, uncertain, broken].map((e) => e.verdict),
			).toEqual(["acceptable", "changes-required", "uncertain", "broken"]);
			for (const envelope of [acceptable, changes, uncertain, broken])
				expect(validate(envelope, schema)).toEqual([]);
			const help = runOdin(["--help"]).json();
			expect(help.data.commands.map((command) => command.name)).toContain(
				"scan",
			);
		},
		TIMEOUT,
	);
});

// ---- data.fixes: how to fix each blocking finding --------------------------------

const REMOVE = "remove it from the branch (and rotate it if it was real)";
const TRACKED_ENV_FIX =
	"remove the file from git (git rm --cached) and rotate it if it was real";
const fixOf = (file, rule_id, fix) => ({
	file,
	rule_id,
	fix,
	allow: { path: file, rule_id, reason: "<why this is safe to commit>" },
});
const fixesOf = (result) => result.envelope.data.fixes;

describe("data.fixes", () => {
	it(
		"one fix per (file, rule_id): a token rule, private-key and tracked-env-file, never the value",
		() => {
			const dir = repo();
			commit(dir, {
				"k.txt": `${GH}\nagain ${GH}\n${AWS}\n`,
				"fixtures/key.pem": `${PEM}\n`,
				"config/.env": `TOKEN=${GH}\n`,
			});
			const result = scan(dir, "--all");
			// Sorted by file, then rule_id.
			expect(fixesOf(result)).toEqual([
				fixOf("config/.env", "github-token", REMOVE),
				fixOf("config/.env", "tracked-env-file", TRACKED_ENV_FIX),
				fixOf("fixtures/key.pem", "private-key", REMOVE),
				fixOf("k.txt", "aws-access-key-id", REMOVE),
				fixOf("k.txt", "github-token", REMOVE),
			]);
			const text = JSON.stringify(fixesOf(result));
			for (const value of [GH, AWS, PEM, "again", "TOKEN="])
				expect(text).not.toContain(value);
			const schema = runOdin(["scan", "--schema"]).json();
			expect(validate(result.envelope, schema)).toEqual([]);
			const allow = fixesOf(result)[0].allow;
			expect(typeof allow).toBe("object");
		},
		TIMEOUT,
	);

	it(
		"a tracked env file's fix never carries its path, so a name holding shell syntax cannot run",
		() => {
			const dir = repo();
			const path = 'a"$(x)/.env';
			// Only in the index: Windows forbids `"` in a file name on disk.
			git(
				dir,
				"-c",
				"core.protectNTFS=false",
				"update-index",
				"--add",
				"--cacheinfo",
				`100644,${blobOf(dir, "A=1\n")},${path}`,
			);
			git(dir, "commit", "-q", "-m", "env");
			const fixes = fixesOf(scan(dir, "--all"));
			expect(fixes).toEqual([fixOf(path, "tracked-env-file", TRACKED_ENV_FIX)]);
			for (const { fix } of fixes) expect(fix).not.toContain('"$(x)');
		},
		TIMEOUT,
	);

	it(
		"personal-path and private-term say to remove it",
		() => {
			const dir = repo();
			const terms = join(tempDir(), "terms.txt");
			writeFileSync(terms, `${TERM}\n`);
			vi.stubEnv("ODIN_PRIVATE_TERMS", terms);
			commit(dir, { "docs/a.md": `see ${HOME}\nfor ${TERM}\n` });
			const result = scan(dir, "--all");
			expect(fixesOf(result)).toEqual([
				fixOf("docs/a.md", "personal-path", REMOVE),
				fixOf("docs/a.md", "private-term", REMOVE),
			]);
			expect(JSON.stringify(fixesOf(result))).not.toContain(TERM);
		},
		TIMEOUT,
	);

	it(
		"a suppressed finding has no fix",
		() => {
			const dir = repo();
			commit(dir, { "fixtures/key.pem": `${PEM}\n`, "k.txt": `${GH}\n` });
			put(dir, {
				".odin/config.json": JSON.stringify({
					version: 1,
					secrets: {
						allow: [
							{ path: "fixtures/**", rule_id: "private-key", reason: "x" },
						],
					},
				}),
			});
			expect(fixesOf(scan(dir, "--all"))).toEqual([
				fixOf("k.txt", "github-token", REMOVE),
			]);
		},
		TIMEOUT,
	);

	it(
		"unreadable and too-large blobs have no fix; a clean scan has an empty list",
		() => {
			const dir = repo();
			expect(fixesOf(scan(dir, "--all"))).toEqual([]);
			git(
				dir,
				"update-index",
				"--add",
				"--cacheinfo",
				`100644,${"3".repeat(40)},ghost.txt`,
			);
			const ghost = scan(dir, "--staged");
			expect(findingsOf(ghost)).toEqual([
				finding("ghost.txt", null, "unreadable"),
			]);
			expect(fixesOf(ghost)).toEqual([]);
			git(dir, "rm", "-q", "--cached", "ghost.txt");
			commit(dir, { "big.txt": `${GH}\n`.repeat(1_300_000) });
			const big = scan(dir, "--all");
			expect(findingsOf(big)).toEqual([finding("big.txt", null, "too-large")]);
			expect(fixesOf(big)).toEqual([]);
		},
		TIMEOUT,
	);
});
