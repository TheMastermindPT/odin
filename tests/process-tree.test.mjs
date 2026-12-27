// tests/process-tree.test.mjs: a process and all that it started (src/process-tree.ts), read
// from the lists that ps and Windows print, and once from this computer.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rowsIn, treeAt, treeIn } from "../src/process-tree.ts";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));

describe("the tree of a process", () => {
	const rows = rowsIn(
		[
			"    1     0 1-02:03:04 /sbin/init",
			"   10     1    00:01.50 node run-launch.ts start",
			"   11    10    02:00:01 claude -p",
			"   12    11       00:02 sleep 5",
			"   99     1       00:07 another",
			"  not a row",
		].join("\r\n"),
	);

	it("holds what it started, and what that started, with the time they used", () => {
		expect(treeIn(rows, 10)).toEqual({
			pids: [10, 11, 12],
			cpu: 1500 + 7_201_000 + 2000,
			hasQueue: false,
		});
		expect(treeIn(rows, 1)?.cpu).toBeGreaterThan(93_784_000);
		expect(treeIn(rows, 13)).toBe(null);
	});

	it("comes to an end when pids that were used again make a circle", () => {
		const circle = rowsIn("7 8 100 a\n8 7 200 b\n");
		expect(treeIn(circle, 7)).toMatchObject({ pids: [7, 8], cpu: 300 });
	});

	it.each([
		["node /home/me/odin/bin/odin queue -- pnpm test", true],
		[
			String.raw`"C:\Program Files\nodejs\node.exe" "C:\odin\bin\odin" "queue" --slots 2 -- pnpm test`,
			true,
		],
		["bash -c node /home/me/odin/bin/odin queue -- pnpm test; sleep 99", false],
		["node /home/me/odin/bin/odin next", false],
		["node /home/me/tool.js queue", false],
	])("%s: %s", (command, hasQueue) => {
		const tree = treeIn([{ pid: 1, parent: 0, cpu: 0, command }], 1);
		expect(tree?.hasQueue).toBe(hasQueue);
	});
});

it(
	"an odin queue that runs on this computer is found in the tree",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "process-tree-"));
		const args = [ODIN, "queue", "--", process.execPath, "-e"];
		const child = spawn(
			process.execPath,
			[...args, "setTimeout(() => {}, 60_000)"],
			{ env: { ...process.env, ODIN_QUEUE_DIR: dir }, stdio: "ignore" },
		);
		try {
			await new Promise((done) => child.once("spawn", done));
			expect(treeAt(process.pid)).toMatchObject({
				pids: expect.arrayContaining([process.pid, child.pid]),
				hasQueue: true,
			});
		} finally {
			const gone = new Promise((done) => child.once("exit", done));
			child.kill();
			await gone;
			rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
		}
	},
	scaled(60_000),
);
