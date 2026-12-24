// evidence.ts — fixtures for the `odin evidence` tests: a feature branch in a fresh
// repository, a test PATH whose `gh` is tests/fixtures/evidence/fake-gh.mjs (never the
// real GitHub CLI; git's folder is shimmed when it also holds a gh), and a caller that spawns bin/odin with an environment built from
// scratch (a few host keys, never a spread of process.env) and checks every envelope
// against `odin evidence --schema`.

import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { realPosix } from "../../skills/_shared/real-path.mjs";
import { findCommand } from "../../skills/_shared/spawn-tool.mjs";
import { hostBasics } from "./host-env.ts";
import { validate } from "./json-schema.ts";
import { ODIN } from "./odin.ts";
import { headOf, repoCopy } from "./repo-copy.ts";
import { scaled } from "./timeout.mjs";

const FAKE_GH = fileURLToPath(
	new URL("../fixtures/evidence/fake-gh.mjs", import.meta.url),
);
const GH_NAMES = ["gh", "gh.exe", "gh.cmd", "gh.bat"];

const made: string[] = [];

export const cleanupEvidenceFixtures = (): void => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
};

export const tempDir = (prefix: string): string => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), prefix)));
	made.push(dir);
	return dir;
};

const fakeDirs = new Set<string>();
const sameDir = (path: string): string => {
	const full = resolve(path);
	return process.platform === "win32" ? full.toLowerCase() : full;
};

/** Throws unless the first `gh` on `env`'s PATH is a fixture's fake shim. */
export const assertNoRealGh = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
	for (const dir of String(env.PATH ?? "").split(delimiter)) {
		if (!GH_NAMES.some((name) => existsSync(join(dir, name)))) continue;
		if (fakeDirs.has(sameDir(dir))) return env;
		throw new Error(`test env reaches a real gh in ${dir}`);
	}
	return env;
};

/** A folder holding a `gh` shim that runs the fake. */
const fakeGhDir = (): string => {
	const dir = tempDir("odin-evidence-bin-");
	if (process.platform === "win32")
		writeFileSync(
			join(dir, "gh.cmd"),
			`@"${process.execPath}" "${FAKE_GH}" %*\r\n`,
		);
	else {
		const shim = join(dir, "gh");
		writeFileSync(
			shim,
			`#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`,
		);
		chmodSync(shim, 0o755);
	}
	fakeDirs.add(sameDir(dir));
	return dir;
};

/** A fresh folder whose only entry is a `git` shim to `git` (POSIX). */
const gitShimDir = (git: string): string => {
	const dir = tempDir("odin-evidence-git-");
	const shim = join(dir, "git");
	writeFileSync(shim, `#!/bin/sh\nexec "${git}" "$@"\n`);
	chmodSync(shim, 0o755);
	return dir;
};

/** The folder of `pathValue` (a PATH) that holds git, never one that also holds a gh:
    then a fresh folder with a `git` shim (POSIX), or an error on Windows, where Node
    finds only an .exe or .com and a shim cannot stand in for git. */
export const gitPathDirs = (pathValue: string): string[] =>
	pathValue
		.split(delimiter)
		.filter(
			(dir) =>
				dir !== "" && ["git", "git.exe"].some((n) => existsSync(join(dir, n))),
		)
		.slice(0, 1)
		.map((dir) => {
			if (!GH_NAMES.some((name) => existsSync(join(dir, name)))) return dir;
			if (process.platform === "win32")
				throw new Error(
					`git and a gh share ${dir}: the tests cannot put git on PATH without the real gh`,
				);
			return gitShimDir(join(dir, "git"));
		});

const gitDir = (): string[] =>
	gitPathDirs(String(process.env.PATH ?? process.env.Path ?? ""));

/** A fresh folder whose only entry is a shim to this machine's ast-grep, which the
    preflight needs for JS/TS tests; none when it has none. The shim adds node's folder to
    PATH: an npm-installed ast-grep is a script that looks for node there. */
const astGrepDir = (): string[] => {
	const found = findCommand("ast-grep");
	if (found === "") return [];
	const bin = resolve(found);
	const node = dirname(process.execPath);
	const dir = tempDir("odin-evidence-sg-");
	const isWindows = process.platform === "win32";
	const shim = join(dir, isWindows ? "ast-grep.cmd" : "ast-grep");
	writeFileSync(
		shim,
		isWindows
			? `@set "PATH=${node};%PATH%"\r\n@call "${bin}" %*\r\n`
			: `#!/bin/sh\nPATH="${node}:$PATH" exec "${bin}" "$@"\n`,
	);
	chmodSync(shim, 0o755);
	return [dir];
};

export type Envelope = {
	readonly status: string;
	readonly verdict: string;
	readonly summary: string;
	readonly data: {
		readonly card: Record<string, unknown> & {
			readonly line: string;
			readonly gates: readonly { name: string; state: string; label: string }[];
			readonly slices: readonly Record<string, unknown>[];
		};
		readonly markdown: string;
	} | null;
	readonly diagnostics: readonly string[];
};

let schemaCache: Record<string, unknown> | undefined;

/** The fake gh's files and the env every call of one test shares. */
export const ghWorld = () => {
	const io = tempDir("odin-evidence-io-");
	const files = {
		state: join(io, "gh-state.json"),
		log: join(io, "gh-log.jsonl"),
		summary: join(io, "step-summary.md"),
		event: join(io, "event.json"),
		terms: join(io, "terms.txt"),
	};
	const path = [fakeGhDir(), ...gitDir(), ...astGrepDir()].join(delimiter);
	const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv =>
		assertNoRealGh({
			...hostBasics(),
			PATH: path,
			ODIN_PRIVATE_TERMS: "",
			FAKE_GH_STATE: files.state,
			FAKE_GH_LOG: files.log,
			...extra,
		});
	const calls = (): string[][] =>
		existsSync(files.log)
			? readFileSync(files.log, "utf-8")
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line) as string[])
			: [];
	const comments = (): { id: number; body: string }[] =>
		existsSync(files.state)
			? (JSON.parse(readFileSync(files.state, "utf-8")).comments as {
					id: number;
					body: string;
				}[])
			: [];
	return { io, files, env, calls, comments };
};

/** `odin evidence ...args` in `cwd` with `env`; the envelope must match the schema. */
export const callEvidence = (
	args: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): { status: number | null; env: Envelope; stdout: string } => {
	const run = (argv: readonly string[]) =>
		spawnSync(process.execPath, [ODIN, ...argv], {
			cwd,
			encoding: "utf-8",
			timeout: scaled(90_000),
			env: assertNoRealGh(env),
		});
	schemaCache ??= JSON.parse(run(["evidence", "--schema"]).stdout);
	const res = run(["evidence", ...args]);
	const envelope = JSON.parse(res.stdout);
	const errors = validate(envelope, schemaCache as Record<string, unknown>);
	if (errors.length)
		throw new Error(`envelope breaks the schema: ${errors.join("; ")}`);
	return { status: res.status, env: envelope as Envelope, stdout: res.stdout };
};

const gitIn =
	(dir: string) =>
	(...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();

/** Makes the repository `evidenceRepo` starts from in `dir`; returns its base commit. */
const evidenceBase = (dir: string): string => {
	const git = gitIn(dir);
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	writeFileSync(join(dir, "README.md"), "base\n");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	const base = git("rev-parse", "HEAD");
	git("switch", "-q", "-c", "feat/x");
	return base;
};

/** A repository on `main` with one base commit, switched to `feat/x`. */
export const evidenceRepo = () => {
	const dir = tempDir("odin-evidence-");
	const base = repoCopy("evidence", dir, evidenceBase);
	const git = gitIn(dir);
	const put = (rel: string, text: string | Buffer) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return path;
	};
	let n = 0;
	/** Commits every change with the full `message`; returns the new SHA. */
	const commit = (
		message: string,
		files: Record<string, string | Buffer> = {},
	) => {
		for (const [rel, text] of Object.entries(files)) put(rel, text);
		if (Object.keys(files).length === 0) put(`notes/n${n}.txt`, String(n));
		n += 1;
		const msg = join(tempDir("odin-evidence-msg-"), "msg.txt");
		writeFileSync(msg, message);
		git("add", "-A");
		git("commit", "-q", "-F", msg);
		return headOf(dir);
	};
	return { dir, base, git, put, commit };
};

export const SLICE_FILE = ".odin/artifacts/features/alpha/slices/01-s1.md";

export const CONTRACT = `### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`
`;

export const HOOK_TEST = 'it("asks before any git push", () => {});\n';
