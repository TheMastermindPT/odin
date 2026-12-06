// cross.ts — fixtures for the `odin cross` tests: a small repository at a known revision,
// a test PATH whose `agy` is tests/fixtures/cross/fake-agy.mjs (never the real CLI), and
// a caller that checks every envelope against `odin cross --schema`. Every env is built
// from scratch and passes `assertNoRealAgy` (tests/cross-env-isolation.test.mjs).

import { execFileSync } from "node:child_process";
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
import { resolveAgy } from "../../src/cross-drivers.ts";
import { hostBasics } from "./host-env.ts";
import { validate } from "./json-schema.ts";
import { runOdin } from "./odin.ts";

const FAKE_AGY = fileURLToPath(
	new URL("../fixtures/cross/fake-agy.mjs", import.meta.url),
);

export const CART = [
	"export const name = 'cart';",
	"export const cap = 2;",
	"export const add = (items, item) =>",
	"\titems.length >= cap ? items : [...items, item];",
	"",
].join("\n");

const made: string[] = [];

/** Removes every folder the fixtures made. */
export const cleanupCrossFixtures = (): void => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
};

const tempDir = (prefix: string): string => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), prefix)));
	made.push(dir);
	return dir;
};

/** A PATH entry holds an agy of its own: a real one never runs in these tests. */
const hasAgy = (dir: string): boolean =>
	["agy", "agy.exe", "agy.cmd", "agy.bat"].some((name) =>
		existsSync(join(dir, name)),
	);

/** The folders whose agy shim runs the fake: the only agy a test may reach. */
const fakeDirs = new Set<string>();
const sameDir = (path: string): string => {
	const full = resolve(path);
	return process.platform === "win32" ? full.toLowerCase() : full;
};

/** Throws when `env` can reach an agy that is not a fixture's fake shim (on PATH or,
    on Windows, under LOCALAPPDATA), the way `odin cross` itself would find one. */
export const assertNoRealAgy = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
	const found = resolveAgy(env);
	if (found !== null && !fakeDirs.has(sameDir(dirname(found))))
		throw new Error(`test env reaches a real agy: ${found}`);
	return env;
};

const basePath = (): string[] =>
	String(process.env.PATH ?? process.env.Path ?? "")
		.split(delimiter)
		.filter((dir) => dir !== "" && !hasAgy(dir));

/** The PATH folder that holds git, the one tool `odin cross` needs. */
const gitDir = (): string[] =>
	basePath()
		.filter((dir) =>
			["git", "git.exe"].some((name) => existsSync(join(dir, name))),
		)
		.slice(0, 1);

/** A folder holding an `agy` shim that runs the fake. */
const fakeAgyDir = (): string => {
	const dir = tempDir("odin-cross-bin-");
	if (process.platform === "win32")
		writeFileSync(
			join(dir, "agy.cmd"),
			`@"${process.execPath}" "${FAKE_AGY}" %*\r\n`,
		);
	else {
		const shim = join(dir, "agy");
		writeFileSync(
			shim,
			`#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGY}" "$@"\n`,
		);
		chmodSync(shim, 0o755);
	}
	fakeDirs.add(sameDir(dir));
	return dir;
};

export type Envelope = {
	readonly command: string;
	readonly status: string;
	readonly verdict: string;
	readonly summary: string;
	readonly data: Record<string, unknown> | null;
	readonly diagnostics: readonly string[];
};

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();

/** A repository with `src/cart.ts` committed, plus the fake's files and env. */
export const crossRepo = (
	options: { readonly agy?: boolean; readonly config?: unknown } = {},
) => {
	const dir = tempDir("odin-cross-");
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "p@example.invalid");
	git(dir, "config", "user.name", "p");
	git(dir, "config", "core.autocrlf", "false");
	mkdirSync(join(dir, "src"));
	writeFileSync(join(dir, "src/cart.ts"), CART);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "cart");
	const rev = git(dir, "rev-parse", "HEAD");
	const config =
		"config" in options
			? options.config
			: {
					version: 1,
					review: { cross: { driver: "auto" } },
				};
	if (config !== null) {
		mkdirSync(join(dir, ".odin"));
		writeFileSync(join(dir, ".odin/config.json"), JSON.stringify(config));
	}
	const io = tempDir("odin-cross-io-");
	const files = {
		packet: join(io, "packet.md"),
		answer: join(io, "answer.json"),
		log: join(io, "agy-log.json"),
		seen: join(io, "agy-seen.txt"),
	};
	writeFileSync(
		files.packet,
		"# Review packet\n\nReview `src/cart.ts` for the capacity rule.\n",
	);
	// Built from scratch: a PATH of the fake's folder (or, for no agy, one empty folder)
	// plus git's own, never the rest of the host's (under WSL an unreadable /mnt/c folder
	// there must not decide the result), and a LOCALAPPDATA of the test's own.
	const path = [
		options.agy === false ? tempDir("odin-cross-empty-") : fakeAgyDir(),
		...gitDir(),
	];
	const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv =>
		assertNoRealAgy({
			...hostBasics(),
			PATH: path.join(delimiter),
			LOCALAPPDATA: tempDir("odin-cross-localappdata-"),
			ODIN_PRIVATE_TERMS: "",
			FAKE_AGY_ANSWER: files.answer,
			FAKE_AGY_LOG: files.log,
			FAKE_AGY_SEEN: files.seen,
			...extra,
		});
	const answer = (value: unknown) =>
		writeFileSync(files.answer, JSON.stringify(value));
	/** The human answer file `<git-dir>/odin/last-answer.json` of this worktree, written
	    with `text` when given, else as the cycle hook would at `at` (ms). */
	const lastAnswer = (
		at: number,
		answers: readonly (string | null)[] = ["Yes"],
		text?: string,
	): string => {
		const file = join(
			git(dir, "rev-parse", "--absolute-git-dir"),
			"odin",
			"last-answer.json",
		);
		mkdirSync(dirname(file), { recursive: true });
		const questions = answers.map((value, i) => ({
			header: null,
			question_sha256: String(i).repeat(64),
			answer: value,
		}));
		writeFileSync(
			file,
			text ??
				JSON.stringify({
					at: new Date(at).toISOString(),
					session_id: "s-cross",
					worktree: realPosix(dir),
					questions,
				}),
		);
		return file;
	};
	const spawned = () => existsSync(files.seen);
	const agyLog = () =>
		JSON.parse(readFileSync(files.log, "utf-8")) as {
			argv: string[];
			cwd: string;
			prompt: string;
			packetPath: string | null;
			packetRead: boolean;
			packet: string | null;
			patch: string | null;
			stdinNull: boolean;
		};
	const commonDir = () =>
		realPosix(
			git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		);
	const worktrees = () =>
		git(dir, "worktree", "list", "--porcelain")
			.split("\n")
			.filter((line) => line.startsWith("worktree "));
	return {
		dir,
		rev,
		io,
		files,
		env,
		answer,
		lastAnswer,
		spawned,
		agyLog,
		commonDir,
		worktrees,
		git: (...args: string[]) => git(dir, ...args),
	};
};

let crossSchema: Record<string, unknown> | undefined;
const schemaOfCross = () => {
	crossSchema ??= runOdin(["cross", "--schema"], tmpdir()).json();
	return crossSchema;
};

/** `odin cross ...args` in `cwd` with `env`; its envelope must match the schema. */
export const callCross = (
	args: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): { readonly status: number | null; readonly env: Envelope } => {
	const res = runOdin(["cross", ...args], cwd, assertNoRealAgy(env));
	const envelope = res.json();
	const errors = validate(envelope, schemaOfCross());
	if (errors.length)
		throw new Error(`envelope breaks the schema: ${errors.join("; ")}`);
	return { status: res.status, env: envelope as unknown as Envelope };
};

/** A review finding the fake answers with, quoting `src/cart.ts` line 2. */
export const finding = (
	id: string,
	quoted: readonly string[] = ["export const cap = 2;"],
	path = "src/cart.ts",
) => ({
	id,
	title: `finding ${id}`,
	severity: "major",
	claim: "the cap is hard-coded",
	evidence: [{ path, startLine: 2, endLine: 2, quoted: [...quoted] }],
});
