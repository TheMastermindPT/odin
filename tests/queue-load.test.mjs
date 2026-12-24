// tests/queue-load.test.mjs: `odin queue` looks at the computer before a command starts
// (src/machine-load.ts reads it, src/queue-load.ts decides). The clock, the memory and the
// processor are made up here, so nothing waits; the last part runs bin/odin and the queue
// command itself, with limits that no computer meets, or none at all.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { availableMemory, lookAt } from "../src/machine-load.ts";
import { queueCommand } from "../src/queue-command.ts";
import { limitsIn, mostWorkers, waitForComputer } from "../src/queue-load.ts";
import { heavyCall } from "../src/run-load.ts";
import { git } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const GB = 1024 ** 3;
const MIN = 60_000;
const ODIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const NODE = process.execPath;

const dirs = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
});
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-load-"));
	dirs.push(dir);
	return dir;
};

describe("the memory a program can still get", () => {
	const never = () => {
		throw new Error("not on this system");
	};
	const probe = (platform, fields) => ({
		platform,
		freemem: never,
		meminfo: never,
		vmStat: never,
		...fields,
	});

	it("Windows: what the system calls free holds the reclaimable memory already", () => {
		expect(availableMemory(probe("win32", { freemem: () => 5 * GB }))).toBe(
			5 * GB,
		);
	});

	it("Linux: MemAvailable, not MemFree", () => {
		const meminfo = () =>
			"MemTotal:       16303428 kB\nMemFree:          512000 kB\nMemAvailable:    8388608 kB\nBuffers:          104932 kB\n";
		expect(availableMemory(probe("linux", { meminfo }))).toBe(8 * GB);
	});

	it("macOS: free, speculative and inactive pages, by the page size it names", () => {
		const vmStat = () =>
			[
				"Mach Virtual Memory Statistics: (page size of 16384 bytes)",
				"Pages free:                               65536.",
				"Pages active:                            400000.",
				"Pages inactive:                          131072.",
				"Pages speculative:                        65536.",
				"Pages wired down:                        120000.",
			].join("\n");
		expect(availableMemory(probe("darwin", { vmStat }))).toBe(4 * GB);
	});

	it.each([
		["linux", { meminfo: () => "MemFree: 12 kB\n" }],
		["linux", {}],
		["darwin", { vmStat: () => "vm_stat: no such thing" }],
		["darwin", {}],
		["freebsd", { freemem: () => 1 }],
	])("%s with %o cannot be measured: null, never a guess", (system, fields) => {
		expect(availableMemory(probe(system, fields))).toBeNull();
	});
});

/** Two readings of one processor with `idle` and `busy` ms between them. */
const twoSamples = (idle, busy) => {
	const at = (i, u) => [
		{ times: { user: u, nice: 0, sys: 0, idle: i, irq: 0 } },
	];
	const samples = [at(1_000, 1_000), at(1_000 + idle, 1_000 + busy)];
	return () => samples.shift() ?? [];
};

describe("a look at the computer", () => {
	const look = (fields) => {
		const slept = [];
		const seen = lookAt({
			memory: () => 4 * GB,
			cpus: twoSamples(500, 1_500),
			sleep: (ms) => slept.push(ms),
			...fields,
		});
		return { ...seen, slept };
	};

	it("the processor is measured between two samples, a few seconds apart", () => {
		expect(look({})).toEqual({ free: 4 * GB, busy: 0.75, slept: [2_000] });
	});

	it("the lower one of two readings of the memory counts", () => {
		const readings = [5 * GB, 2 * GB];
		expect(look({ memory: () => readings.shift() }).free).toBe(2 * GB);
	});

	it.each([
		["no processors named", () => []],
		["counters that stand still", twoSamples(0, 0)],
	])("%s: the load is unknown, not 0", (_what, cpus) => {
		expect(look({ cpus }).busy).toBeNull();
	});
});

describe("the limits", () => {
	it("3 GB of free memory, an eighth of a smaller computer's, and 90% of the processor", () => {
		expect(limitsIn({}, 32 * GB)).toEqual({ free: 3 * GB, busy: 0.9 });
		expect(limitsIn({}, 8 * GB)).toEqual({ free: GB, busy: 0.9 });
	});

	it("the environment changes them; 0 GB and 100% ask for nothing", () => {
		const env = { ODIN_QUEUE_FREE_GB: "1.5", ODIN_QUEUE_MAX_CPU: "75" };
		expect(limitsIn(env, 32 * GB)).toEqual({ free: 1.5 * GB, busy: 0.75 });
		expect(
			limitsIn({ ODIN_QUEUE_FREE_GB: "0", ODIN_QUEUE_MAX_CPU: "100" }, GB),
		).toEqual({ free: 0, busy: 1 });
		expect(limitsIn({ ODIN_QUEUE_FREE_GB: "" }, 32 * GB).free).toBe(3 * GB);
	});

	it.each([
		{ ODIN_QUEUE_FREE_GB: "lots" },
		{ ODIN_QUEUE_FREE_GB: "-1" },
		{ ODIN_QUEUE_MAX_CPU: "0" },
		{ ODIN_QUEUE_MAX_CPU: "101" },
	])("%j is a wrong call that names the variable", (env) => {
		expect(() => limitsIn(env, GB)).toThrow(Object.keys(env)[0]);
	});
});

/** waitForComputer over `looks` (the last one stays), on a clock that only sleeps move. */
const waitOver = (looks, { maxWait = Number.POSITIVE_INFINITY } = {}) => {
	const said = [];
	const left = [...looks];
	let clock = 0;
	const room = waitForComputer({
		limits: { free: 3 * GB, busy: 0.9 },
		since: 0,
		maxWait,
		look: () => {
			clock += 2_000;
			return left.length > 1 ? left.shift() : left[0];
		},
		now: () => clock,
		sleep: (ms) => {
			clock += ms;
		},
		say: (line) => said.push(line),
	});
	return { room, said, clock };
};
const FINE = { free: 10 * GB, busy: 0.4 };
const LOW = { free: 1.2 * GB, busy: 0.4 };
const FULL = { free: 10 * GB, busy: 0.97 };

describe("waiting for the computer", () => {
	it("enough of both: it starts after one look, and says nothing", () => {
		const { room, said, clock } = waitOver([FINE]);
		expect(room).toEqual({ kind: "ready", busy: 0.4 });
		expect(said).toEqual([]);
		expect(clock).toBe(2_000);
	});

	it("too little memory: it says how much is free and needed, and starts once there is enough", () => {
		const { room, said } = waitOver([LOW, LOW, FINE]);
		expect(room.kind).toBe("ready");
		expect(said).toEqual([
			"waiting for memory: 1.2 GB free, 3 GB needed",
			"started after less than a minute",
		]);
	});

	it("a full processor waits too, and both are named together", () => {
		expect(waitOver([FULL, FINE]).said[0]).toBe(
			"waiting for the processor: 97% in use, at most 90% wanted",
		);
		expect(waitOver([{ ...LOW, busy: 0.97 }, FINE]).said[0]).toBe(
			"waiting for memory: 1.2 GB free, 3 GB needed; and for the processor: 97% in use, at most 90% wanted",
		);
	});

	it("exactly the limits are enough", () => {
		expect(waitOver([{ free: 3 * GB, busy: 0.9 }]).said).toEqual([]);
	});

	it("never for ever: after 10 minutes it starts small and says so, with one line a minute until then", () => {
		const { room, said, clock } = waitOver([LOW]);
		expect(room).toEqual({ kind: "small" });
		expect(clock).toBeGreaterThanOrEqual(10 * MIN);
		expect(clock).toBeLessThan(11 * MIN);
		const waiting = said.filter((line) => line.startsWith("waiting"));
		expect(waiting.length).toBeGreaterThanOrEqual(9);
		expect(waiting.length).toBeLessThanOrEqual(11);
		expect(said.at(-1)).toBe(
			"waited 10 min for memory: 1.2 GB free, 3 GB needed; it starts now with 2 test workers at most, where odin can set them",
		);
	});

	it("--max-wait ends the wait before that, and says what was missing", () => {
		const { room, clock } = waitOver([LOW], { maxWait: 3 * MIN });
		expect(room).toEqual({
			kind: "gave-up",
			why: "memory: 1.2 GB free, 3 GB needed",
		});
		expect(clock).toBeLessThan(4 * MIN);
	});

	it("--max-wait that passed while others ran is no reason to give up when there is room", () => {
		expect(waitOver([FINE], { maxWait: 0 }).room.kind).toBe("ready");
	});

	it("what cannot be measured never blocks", () => {
		expect(waitOver([{ free: null, busy: null }])).toMatchObject({
			room: { kind: "ready", busy: null },
			said: [],
		});
		expect(waitOver([{ free: null, busy: 0.97 }, FINE]).said[0]).toContain(
			"the processor",
		);
	});
});

describe("the workers of a command on a busy computer", () => {
	it("the cores in use are taken off, the developer's 2 among them, never below 2", () => {
		const most = (busy) => mostWorkers({ kind: "ready", busy }, 12);
		expect([null, 0.1, 0.5, 0.97].map(most)).toEqual([null, null, 6, 2]);
		expect(mostWorkers({ kind: "small" }, 12)).toBe(2);
	});

	const repo = () => {
		const dir = temp();
		git(dir, "init", "-q");
		return dir;
	};
	const vitest = ["npx", "vitest", "run"];
	const sharesOf = ({ env }) => [
		env.VITEST_MAX_WORKERS,
		env.PYTEST_XDIST_AUTO_NUM_WORKERS,
	];

	it("inside a run of odin the share gets smaller, never larger", () => {
		const place = { cwd: repo(), cores: 12 };
		const env = {
			ODIN_RUN: "1",
			ODIN_RUN_WORKERS: "VITEST_MAX_WORKERS=4",
			VITEST_MAX_WORKERS: "4",
		};
		const given = (most) =>
			heavyCall({ command: vitest, env }, { ...place, most }).env
				.VITEST_MAX_WORKERS;
		expect(given(undefined)).toBe("10");
		expect(given(6)).toBe("6");
		expect(given(2)).toBe("2");
		expect(given(11)).toBe("10");
	});

	it("the developer's own call is left as it is on a free computer, and limited on a busy one", () => {
		const place = { cwd: repo(), cores: 12 };
		const call = { command: vitest, env: { PATH: "x" } };
		expect(heavyCall(call, place)).toEqual(call);
		expect(sharesOf(heavyCall(call, { ...place, most: 6 }))).toEqual([
			"6",
			"6",
		]);
		expect(
			heavyCall(
				{ command: ["npx", "stryker", "run"], env: {} },
				{ ...place, most: 2 },
			).command,
		).toEqual(["npx", "stryker", "run", "--concurrency", "2"]);
	});

	it("a number of workers that the developer set stays", () => {
		const place = { cwd: repo(), cores: 12, most: 2 };
		const env = { VITEST_MAX_WORKERS: "8" };
		expect(
			heavyCall({ command: vitest, env }, place).env.VITEST_MAX_WORKERS,
		).toBe("8");
		const fixed = [...vitest, "--maxWorkers=4"];
		expect(
			heavyCall({ command: fixed, env: {} }, place).env.VITEST_MAX_WORKERS,
		).toBeUndefined();
	});
});

/** `odin queue ...args` in its own folder with `limits`. */
const run = (args, limits, dir = temp()) => {
	const env = { ...process.env, ODIN_QUEUE_DIR: join(dir, "queue"), ...limits };
	delete env.ODIN_QUEUE_HELD;
	return spawnSync(NODE, [ODIN, "queue", ...args], {
		cwd: dir,
		encoding: "utf-8",
		env,
		timeout: TIMEOUT,
	});
};
const NO_ROOM = { ODIN_QUEUE_FREE_GB: "999999", ODIN_QUEUE_MAX_CPU: "100" };
const ANY_ROOM = { ODIN_QUEUE_FREE_GB: "0", ODIN_QUEUE_MAX_CPU: "100" };

describe("odin queue, run for real", () => {
	it(
		"without room it gives up at --max-wait with 124, says why, and leaves the slot to the next call",
		() => {
			const dir = temp();
			const command = ["--max-wait", "0", "--", NODE, "-e", "console.log(7)"];
			const { status, stdout, stderr } = run(command, NO_ROOM, dir);
			expect(status).toBe(124);
			expect(stderr).toMatch(
				/odin queue: waiting for memory: [\d.]+ GB free, 999999 GB needed/,
			);
			expect(JSON.parse(stdout).summary).toMatch(
				/^gave up after --max-wait; the command did not run. It waited for memory: /,
			);
			const next = run(command, ANY_ROOM, dir);
			expect(next.status, next.stderr).toBe(0);
			expect(next.stdout.trim()).toBe("7");
		},
		TIMEOUT,
	);

	it(
		"a queue inside a queue does not look at the computer again",
		() => {
			const inner = `const { status } = require("node:child_process").spawnSync(process.execPath, [${JSON.stringify(ODIN)}, "queue", "--max-wait", "0", "--", process.execPath, "-e", "process.exit(5)"], { stdio: "inherit", env: { ...process.env, ODIN_QUEUE_FREE_GB: "999999" } }); process.exit(status);`;
			const { status, stderr } = run(["--", NODE, "-e", inner], ANY_ROOM);
			expect(status).toBe(5);
			expect(stderr).not.toContain("memory");
		},
		TIMEOUT,
	);

	it(
		"the command runs below normal priority, also outside a run of odin",
		() => {
			const { stdout } = run(["--", NODE, "-p", "os.getPriority()"], ANY_ROOM);
			expect(Number(stdout)).toBeGreaterThanOrEqual(
				constants.priority.PRIORITY_BELOW_NORMAL,
			);
		},
		TIMEOUT,
	);

	it("a limit that is no number is a wrong call, exit 125", () => {
		const { status, stderr } = run(["--", NODE, "-e", ""], {
			...ANY_ROOM,
			ODIN_QUEUE_MAX_CPU: "much",
		});
		expect(status).toBe(125);
		expect(stderr).toContain("ODIN_QUEUE_MAX_CPU");
	});

	it(
		"after the 10 minutes the command itself gets the small share",
		() => {
			const dir = temp();
			git(dir, "init", "-q");
			vi.stubEnv("ODIN_QUEUE_DIR", join(dir, "queue"));
			for (const [name, value] of Object.entries(NO_ROOM))
				vi.stubEnv(name, value);
			for (const name of [
				"ODIN_QUEUE_HELD",
				"ODIN_RUN",
				"ODIN_RUN_WORKERS",
				"VITEST_MAX_WORKERS",
				"PYTEST_XDIST_AUTO_NUM_WORKERS",
			])
				vi.stubEnv(name, undefined);
			let clock = 0;
			const now = () => {
				clock += 11 * MIN;
				return clock;
			};
			const write =
				'require("node:fs").writeFileSync("seen", String(process.env.PYTEST_XDIST_AUTO_NUM_WORKERS))';
			const { exitCode } = queueCommand.live(["--", NODE, "-e", write], {
				cwd: dir,
				now,
			});
			expect(exitCode).toBe(0);
			expect(readFileSync(join(dir, "seen"), "utf-8")).toBe("2");
		},
		TIMEOUT,
	);
});
