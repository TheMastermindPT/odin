// tests/spawn-tool-tree.test.mjs — a timed spawnToolSync call keeps its tool's whole
// process tree in hand: a Ctrl-C to the caller's process group stops it (POSIX), output
// over `maxBuffer` stops it, and the launcher in between relays output, exit codes and
// signals unchanged.

import { spawn } from "node:child_process";
import {
	closeSync,
	existsSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	descendantsOf,
	processTable,
	stopTree,
} from "../skills/_shared/process-tree.mjs";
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

/** A caller in a process group of its own (as a terminal starts a command) whose
    spawnToolSync runs `sh` that writes `marker` after `delay` seconds (or `tool`'s
    `[bin, args]` instead); resolves once it runs. `stderr` is the caller's (and so the
    launcher's) stderr. */
const startCaller = async (
	timeout,
	{ delay = 3, tool, stderr = "ignore" } = {},
) => {
	const dir = tempDir("odin-spawn-ctrlc-");
	const marker = join(dir, "late.txt");
	const [bin, args] = tool ?? [
		"sh",
		["-c", `sleep ${delay}; echo late > ${marker}`],
	];
	const started = join(dir, "started");
	const parent = join(dir, "parent.mjs");
	writeFileSync(
		parent,
		[
			`import { writeFileSync } from "node:fs";`,
			`import { spawnToolSync } from ${JSON.stringify(SPAWN_TOOL)};`,
			`const options = { stdio: "inherit"${timeout ? `, timeout: ${timeout}` : ""} };`,
			`writeFileSync(${JSON.stringify(started)}, "");`,
			`spawnToolSync(${JSON.stringify(bin)}, ${JSON.stringify(args)}, options);`,
		].join("\n"),
	);
	const caller = spawn(NODE, [parent], {
		detached: true,
		stdio: ["ignore", "ignore", stderr],
	});
	await until(started, scaled(10_000));
	await pause(1_000);
	return { caller, marker };
};

describe.skipIf(windows)("spawn-tool on POSIX: signals", () => {
	it(
		"SIGTERM to the launcher alone stops the tool's tree after the grace",
		async () => {
			const { caller, marker } = await startCaller(20_000, { delay: 6 });
			const [launcher] = descendantsOf(caller.pid, processTable());
			process.kill(launcher, "SIGTERM");
			await pause(7_000);
			expect(existsSync(marker), "the tool wrote after SIGTERM").toBe(false);
			try {
				process.kill(-caller.pid, "SIGKILL");
			} catch {
				/* the caller ended with its call */
			}
		},
		TEST_TIMEOUT,
	);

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

	it(
		"a timeout after the tool ended, its leftover holding the output, is never a clean stop",
		() => {
			const res = spawnToolSync("sh", ["-c", "(sleep 3) & exit 0"], {
				encoding: "utf-8",
				timeout: 1_000,
			});
			expect(res.error?.code).toBe("ETIMEDOUT");
			expect(res.killTree).toMatchObject({ ok: false });
			expect(res.killTree.detail).toMatch(/out of reach/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Ctrl-C to the caller's group reaches the tool once, never twice",
		async () => {
			const dir = tempDir("odin-spawn-count-");
			const log = join(dir, "sigints");
			const counter = join(dir, "count.cjs");
			writeFileSync(
				counter,
				[
					'const { writeFileSync } = require("node:fs");',
					"let n = 0;",
					'process.on("SIGINT", () => {',
					`\twriteFileSync(${JSON.stringify(log)}, String(++n));`,
					"\tsetTimeout(() => process.exit(0), 1500);",
					"});",
					"setInterval(() => {}, 1000);",
				].join("\n"),
			);
			const { caller } = await startCaller(20_000, {
				tool: [NODE, [counter]],
			});
			process.kill(-caller.pid, "SIGINT");
			await pause(4_000);
			expect(readFileSync(log, "utf-8")).toBe("1");
		},
		TEST_TIMEOUT,
	);

	it(
		"a launcher whose caller is gone reports nothing and prints no stack",
		async () => {
			const dir = tempDir("odin-spawn-epipe-");
			const errors = join(dir, "stderr.txt");
			const fd = openSync(errors, "w");
			const { caller } = await startCaller(1_500, { delay: 5, stderr: fd });
			closeSync(fd);
			process.kill(caller.pid, "SIGKILL");
			// The launcher times the tool out and reports to a caller that is gone.
			await pause(3_000);
			expect(readFileSync(errors, "utf-8")).toBe("");
		},
		TEST_TIMEOUT,
	);

	// A signal to the whole group, as a terminal's Ctrl-C or a supervisor's kill of the
	// command sends it; SIGKILL leaves the launcher no say, so the tool must share the
	// caller's group to die with it.
	it.each(
		["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"].flatMap((signal) =>
			[0, 20_000].map((timeout) => [signal, timeout]),
		),
	)(
		"%s to the caller's process group stops the tool (timeout %i)",
		async (signal, timeout) => {
			const { caller, marker } = await startCaller(timeout);
			process.kill(-caller.pid, signal);
			await pause(4_000);
			expect(existsSync(marker), `the tool wrote after ${signal}`).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

describe("process-tree: the walk behind a POSIX tree kill", () => {
	/** A process table from `[pid, ppid, start, state]` rows. */
	const tableOf = (rows) =>
		new Map(
			rows.map(([pid, ppid, start = "1", state = "S"]) => [
				pid,
				{ ppid, start, zombie: state === "Z" },
			]),
		);

	/** stopTree on a run of tables (the last one repeats) with the signals it sent. */
	const stopOn = (tables) => {
		const sent = [];
		const res = stopTree(10, {
			table: () => (tables.length > 1 ? tables.shift() : tables[0]),
			sleep: () => {},
			send: (pids, signal) => sent.push([signal, [...pids].sort()]),
		});
		return { res, sent };
	};

	it("finds every descendant, not the process itself or its parent", () => {
		const table = tableOf([
			[1, 0],
			[10, 1],
			[11, 10],
			[12, 10],
			[13, 12],
			[20, 1],
		]);
		expect(descendantsOf(10, table).sort()).toEqual([11, 12, 13]);
		expect(descendantsOf(13, table)).toEqual([]);
	});

	it("SIGKILL goes to the same processes only, never to a reused pid", () => {
		const first = tableOf([
			[10, 1, "100"],
			[11, 10, "101"],
			[12, 11, "102"],
		]);
		// 10 is gone; 11 was orphaned to init but is the same process; 12 is a new
		// process under a reused pid; 13 is new under 11.
		const fresh = tableOf([
			[11, 1, "101"],
			[12, 1, "999"],
			[13, 11, "103"],
		]);
		const { res, sent } = stopOn([first, fresh, tableOf([])]);
		expect(sent).toEqual([
			["SIGTERM", [10, 11, 12]],
			["SIGKILL", [11, 13]],
		]);
		expect(res).toEqual({ pid: 10, status: 0, error: null });
	});

	it("a process still running after SIGKILL is a failed stop; a zombie is not", () => {
		const first = tableOf([
			[10, 1, "100"],
			[11, 10, "101"],
		]);
		expect(stopOn([first, first, tableOf([[10, 1, "100", "Z"]])]).res).toEqual({
			pid: 10,
			status: 0,
			error: null,
		});
		expect(stopOn([first, first, first]).res).toEqual({
			pid: 10,
			status: null,
			error: "still running after SIGKILL: 10, 11",
		});
	});

	it("a process table it cannot read is a failed stop, never a quiet one", () => {
		const res = stopTree(2_147_483_000, {
			table: () => {
				throw new Error("/bin/ps failed (ENOENT)");
			},
			sleep: () => {},
		});
		expect(res).toEqual({
			pid: 2_147_483_000,
			status: null,
			error: "/bin/ps failed (ENOENT)",
		});
	});
});
