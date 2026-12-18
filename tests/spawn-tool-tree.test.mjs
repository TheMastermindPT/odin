// tests/spawn-tool-tree.test.mjs — a timed spawnToolSync call keeps its tool's whole
// process tree in hand: a Ctrl-C to the caller's process group stops it (POSIX), output
// over `maxBuffer` stops it, and the launcher in between relays output, exit codes and
// signals unchanged.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { scaled } from "./helpers/timeout.mjs";
import { treeRunner } from "./helpers/tree-runner.mjs";

const windows = process.platform === "win32";
const TEST_TIMEOUT = scaled(60_000);
const SPAWN_TOOL = pathToFileURL(
	join(import.meta.dirname, "../skills/_shared/spawn-tool.mjs"),
).href;

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits until `path` exists (or `ms` passed). */
const until = async (path, ms) => {
	const end = Date.now() + ms;
	while (!existsSync(path) && Date.now() < end) await pause(50);
};

const NODE = process.execPath;

describe("spawn-tool: a timed call relays its tool unchanged", () => {
	it(
		"stdout, stderr and the exit code come through as they are",
		() => {
			const res = spawnToolSync(
				NODE,
				[
					"-e",
					'process.stdout.write("out"); process.stderr.write("err"); process.exit(7)',
				],
				{ encoding: "utf-8", timeout: scaled(30_000) },
			);
			expect(res.error).toBeUndefined();
			expect([res.stdout, res.stderr, res.status, res.signal]).toEqual([
				"out",
				"err",
				7,
				null,
			]);
			expect(res.output).toHaveLength(3);
		},
		TEST_TIMEOUT,
	);

	it(
		"output over maxBuffer stops the whole tree before the call returns",
		async () => {
			const dir = tempDir("odin-spawn-flood-");
			const late = join(dir, "late.txt");
			const runner = treeRunner(dir, late, scaled(2_000), { flood: 64 * 1024 });
			const res = spawnToolSync(runner.command, runner.args, {
				encoding: "utf-8",
				env: { ...process.env, ...runner.env },
				maxBuffer: 1024,
				timeout: scaled(30_000),
			});
			expect(res.error?.code).toBe("ENOBUFS");
			await pause(scaled(2_000) + 1_500);
			expect(existsSync(late), "the grandchild wrote after the call").toBe(
				false,
			);
			expect(res.killTree).toMatchObject({ ok: true });
		},
		TEST_TIMEOUT,
	);
});

describe.skipIf(windows)("spawn-tool on POSIX: signals", () => {
	it.each([
		["exit 3", { status: 3, signal: null }],
		["kill -TERM $$", { status: null, signal: "SIGTERM" }],
		["kill -INT $$", { status: null, signal: "SIGINT" }],
		["kill -KILL $$", { status: null, signal: "SIGKILL" }],
	])(
		"a timed tool that ends with `%s` reports the same status and signal",
		(script, ended) => {
			const res = spawnToolSync("sh", ["-c", script], {
				encoding: "utf-8",
				timeout: scaled(30_000),
			});
			expect(res.error).toBeUndefined();
			expect({ status: res.status, signal: res.signal }).toEqual(ended);
		},
		TEST_TIMEOUT,
	);

	it.each([0, 20_000])(
		"a Ctrl-C to the caller's process group stops the tool (timeout %i)",
		async (timeout) => {
			const dir = tempDir("odin-spawn-ctrlc-");
			const marker = join(dir, "late.txt");
			const started = join(dir, "started");
			const parent = join(dir, "parent.mjs");
			writeFileSync(
				parent,
				[
					`import { writeFileSync } from "node:fs";`,
					`import { spawnToolSync } from ${JSON.stringify(SPAWN_TOOL)};`,
					`const options = { stdio: "inherit"${timeout ? `, timeout: ${timeout}` : ""} };`,
					`writeFileSync(${JSON.stringify(started)}, "");`,
					`spawnToolSync("sh", ["-c", ${JSON.stringify(`sleep 3; echo late > ${marker}`)}], options);`,
				].join("\n"),
			);
			// The caller in a process group of its own, as a terminal starts a command.
			const caller = spawn(NODE, [parent], { detached: true, stdio: "ignore" });
			await until(started, scaled(10_000));
			await pause(1_000);
			process.kill(-caller.pid, "SIGINT");
			await pause(4_000);
			expect(existsSync(marker), "the tool wrote after Ctrl-C").toBe(false);
		},
		TEST_TIMEOUT,
	);
});
