// fake-ast-grep.ts: a test PATH whose `ast-grep` is tests/fixtures/ratchet/fake-ast-grep.mjs
// (a `.cmd` shim on Windows, so the shim path is the one exercised), or a PATH with no
// ast-grep at all: only git's folder. The PATH is set on process.env with vi.stubEnv,
// since `odin ratchet` runs in-process; vi.unstubAllEnvs puts it back.

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { findCommand } from "../../skills/_shared/spawn-tool.mjs";
import { gitPathDirs, tempDir } from "./evidence.ts";

const FAKE = fileURLToPath(
	new URL("../fixtures/ratchet/fake-ast-grep.mjs", import.meta.url),
);

/** One fake ast-grep call: its argv, its cwd, every file under the cwd, and the rule
    files its config names. */
export type FakeCall = {
	readonly args: readonly string[];
	readonly cwd: string;
	readonly files: Readonly<Record<string, string>>;
	readonly rules: readonly Record<string, unknown>[];
};

const hostPath = (): string =>
	String(process.env.PATH ?? process.env.Path ?? "");

/** A folder holding an `ast-grep` shim that runs the fake. */
const shimDir = (): string => {
	const dir = tempDir("odin-fake-sg-bin-");
	if (process.platform === "win32")
		writeFileSync(
			join(dir, "ast-grep.cmd"),
			`@"${process.execPath}" "${FAKE}" %*\r\n`,
		);
	else {
		const shim = join(dir, "ast-grep");
		writeFileSync(
			shim,
			`#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`,
		);
		chmodSync(shim, 0o755);
	}
	return dir;
};

/** Puts the fake first on PATH; returns its log reader. Extra env goes to the fake. */
export const useFakeAstGrep = (env: Record<string, string> = {}) => {
	const log = join(tempDir("odin-fake-sg-log-"), "calls.jsonl");
	vi.stubEnv("PATH", [shimDir(), hostPath()].join(delimiter));
	vi.stubEnv("FAKE_SG_LOG", log);
	for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
	const calls = (): FakeCall[] =>
		existsSync(log)
			? readFileSync(log, "utf-8")
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line) as FakeCall)
			: [];
	return { calls };
};

/** A PATH holding only git's folder, so no ast-grep is found; throws if one still is. */
export const useNoAstGrep = (): void => {
	vi.stubEnv("PATH", gitPathDirs(hostPath()).join(delimiter));
	if (findCommand("ast-grep") !== "")
		throw new Error("git's folder holds an ast-grep: cannot test it missing");
};
