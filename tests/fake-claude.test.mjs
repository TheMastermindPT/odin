// tests/fake-claude.test.mjs: no test of `odin run` may ever start the real `claude`. A
// session's launcher can outlive its test, and then finds that the stand-in
// (helpers/fake-claude.mjs) was deleted with the test's folder. It must fail there, with a
// clear reason, and never go on to the next `claude` on PATH. A decoy plays the real one.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import { temps } from "./helpers/status.mjs";

const { temp, clean } = temps("odin-fake-claude-");
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

const LAUNCHER = fileURLToPath(
	new URL("../src/run-launch.ts", import.meta.url),
);
const GONE = /the stand-in for claude is gone.*the real one is never started/;

/** A stand-in that was deleted, with a decoy of the real program behind it on PATH. */
const outlived = () => {
	const root = temp();
	const real = `${root}/real`;
	const started = `${root}/started.txt`;
	mkdirSync(real);
	writeFileSync(`${real}/claude.cmd`, `@echo started> "${started}"\r\n`);
	writeFileSync(`${real}/claude`, `#!/bin/sh\necho started > "${started}"\n`);
	chmodSync(`${real}/claude`, 0o755);
	vi.stubEnv("PATH", [real, process.env.PATH].join(delimiter));
	const { env } = fakeClaude(`${root}/bin`);
	const call = () =>
		spawnToolSync("claude", ["agents", "--json"], { env, encoding: "utf-8" });
	expect(call().stdout).toBe("[]");
	rmSync(`${root}/bin`, { recursive: true });
	return { root, env, call, started };
};

it("a call after the stand-in was deleted fails and says why, and starts no other claude", () => {
	const { call, started } = outlived();
	const { status, stderr } = call();
	expect(existsSync(started)).toBe(false);
	expect(status).toBe(97);
	expect(stderr).toMatch(GONE);
});

it("so does the launcher of a session that outlived its test", () => {
	const { root, env, started } = outlived();
	const base = `${root}/turn`;
	const turn = { args: ["-p"], prompt: "/odin:implement x", cwd: root };
	writeFileSync(`${base}.json`, JSON.stringify(turn));
	const { status } = spawnSync(process.execPath, [LAUNCHER, base], { env });
	expect(status).toBe(0);
	expect(existsSync(started)).toBe(false);
	expect(readFileSync(`${base}.err`, "utf-8")).toMatch(GONE);
	expect(readFileSync(`${base}.jsonl`, "utf-8")).toContain(
		'"type":"odin_exit","status":97',
	);
});
