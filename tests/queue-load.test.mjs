// tests/queue-load.test.mjs: `odin queue` looks at the computer before a command starts
// (src/machine-load.ts reads it, src/queue-load.ts decides). The clock, the memory and the
// processor are made up here, so nothing waits; the last part runs bin/odin and the queue
// command itself, with limits that no computer meets, or none at all.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { availableMemory, lookAt, processorTime } from "../src/machine-load.ts";
import {
	limitsIn,
	lookFor,
	waitForComputer,
	waitInSlot,
} from "../src/queue-load.ts";
import { Shortage } from "../src/queue-shortage.ts";
import {
	Queue,
	releaseSlot,
	runsBeside,
	startRun,
} from "../src/queue-slots.ts";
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

describe("the time of the processor", () => {
	const never = () => {
		throw new Error("not on this system");
	};
	const probe = (platform, fields) => ({
		platform,
		cpus: never,
		stat: never,
		isContainer: () => false,
		...fields,
	});
	const STAT =
		"cpu  100 10 40 500 300 5 45 0 20 0\ncpu0 100 10 40 500 300 5 45 0 20 0\nintr 1\n";

	it("Linux: waiting for a disk is idle, and a guest is not counted twice", () => {
		expect(processorTime(probe("linux", { stat: () => STAT }))).toEqual({
			idle: 800,
			all: 1_000,
		});
	});

	it("Windows and macOS: the cores together", () => {
		const times = { user: 10, nice: 1, sys: 5, idle: 80, irq: 4 };
		const cpus = () => [{ times }, { times }];
		for (const platform of ["win32", "darwin"])
			expect(processorTime(probe(platform, { cpus }))).toEqual({
				idle: 160,
				all: 200,
			});
	});

	it.each([
		["a container", { stat: () => STAT, isContainer: () => true }],
		["Linux without /proc/stat", {}],
		["Linux with a file in another form", { stat: () => "cpu0 1 2 3\n" }],
	])("%s: null, so that nothing waits for it", (_what, fields) => {
		expect(processorTime(probe("linux", fields))).toBeNull();
	});
});

/** Readings of a processor that was in use for the shares `busy`, one after the other. */
const inUse = (...busy) => {
	let time = { idle: 0, all: 0 };
	const readings = [];
	for (const share of busy) {
		readings.push(time);
		time = { idle: time.idle + 1_000 * (1 - share), all: time.all + 1_000 };
		readings.push(time);
	}
	return () => readings.shift() ?? time;
};

describe("a look at the computer", () => {
	const look = (fields) => {
		const slept = [];
		const seen = lookAt({
			limits: { free: 3 * GB, busy: 0.9 },
			memory: () => 10 * GB,
			time: inUse(0.5),
			sleep: (ms) => slept.push(ms),
			...fields,
		});
		return { ...seen, slept };
	};

	it("a free computer costs one short look", () => {
		expect(look({})).toEqual({ free: 10 * GB, busy: 0.5, slept: [200] });
	});

	it("near a limit it is measured for longer, and that counts", () => {
		expect(look({ time: inUse(1, 0.75) })).toMatchObject({
			busy: 0.75,
			slept: [200, 2_000],
		});
		const readings = [3.2, 3.2, 3.2, 2].map((n) => n * GB);
		expect(look({ memory: () => readings.shift() })).toMatchObject({
			free: 2 * GB,
			slept: [200, 2_000],
		});
	});

	it("counters that stand still, or none: the load is unknown, not 0", () => {
		expect(look({ time: () => ({ idle: 1, all: 1 }) }).busy).toBeNull();
		expect(look({ time: () => null })).toMatchObject({ busy: null, slept: [] });
	});
});

/** Looks at a computer where one thing is short and the other cannot be measured. */
const NO_MEMORY = { memory: true, processor: null };
const NO_PROCESSOR = { memory: null, processor: true };

describe("a shortage, remembered in the queue's folder", () => {
	const world = () => {
		const root = temp();
		const time = { now: 1_000 * MIN };
		const call = (joined = time.now) =>
			new Shortage(root, joined, () => time.now);
		return { time, call };
	};

	it("the next call goes on with the time that the calls before it waited", () => {
		const { time, call } = world();
		expect(call().see(NO_MEMORY)).toBe(0);
		time.now += 6 * MIN;
		expect(call().see(NO_MEMORY)).toBe(6 * MIN);
		time.now += 5 * MIN;
		expect(call().see(NO_MEMORY)).toBe(11 * MIN);
	});

	it("after some minutes without a word it is over, but not for a call that was in line then", () => {
		const noted = () => {
			const { time, call } = world();
			const joined = time.now;
			call().see(NO_MEMORY);
			time.now += 30 * MIN;
			return { call, joined };
		};
		expect(noted().call().see(NO_MEMORY)).toBe(0);
		const { call, joined } = noted();
		expect(call(joined).see(NO_MEMORY)).toBe(30 * MIN);
	});

	/** What a call waited by now that meets `last`, 5 minutes after `first` and right
	    after `between`. */
	const waitedAfter = (first, between, last) => {
		const { time, call } = world();
		call().see(first);
		time.now += 5 * MIN;
		expect(call().see(between)).toBe(0);
		return call().see(last);
	};

	it("room for what was short ends it, also when the other one is not measured", () => {
		const room = { memory: false, processor: null };
		expect(waitedAfter(NO_MEMORY, room, NO_MEMORY)).toBe(0);
		const idle = { memory: null, processor: false };
		expect(waitedAfter(NO_PROCESSOR, idle, NO_PROCESSOR)).toBe(0);
	});

	it("it lasts while what was short is not measured", () => {
		const unknown = { memory: false, processor: null };
		expect(waitedAfter(NO_PROCESSOR, unknown, NO_PROCESSOR)).toBe(5 * MIN);
	});

	it("room for the one and a shortage of the other is a new shortage", () => {
		const { time, call } = world();
		call().see({ memory: true, processor: false });
		time.now += 5 * MIN;
		expect(call().see({ memory: false, processor: true })).toBe(0);
	});

	it.each([
		["damaged", () => "{"],
		["older than a day", (now) => ({ since: now - 25 * 60 * MIN, seen: now })],
		["begun in the future", (now) => ({ since: now + MIN, seen: now })],
		["seen in the future", (now) => ({ since: now - MIN, seen: now + MIN })],
		["seen over a day ago", (now) => ({ since: now, seen: 0 })],
	])("a file that is %s counts as none", (_what, textAt) => {
		const root = temp();
		const now = Date.now();
		const held = textAt(now);
		const text =
			typeof held === "string"
				? held
				: JSON.stringify({ ...held, short: ["memory"] });
		writeFileSync(join(root, "short.json"), text);
		expect(new Shortage(root, 0, () => now).see(NO_MEMORY)).toBe(0);
		const later = new Shortage(root, 0, () => now + MIN);
		expect(later.see(NO_MEMORY)).toBe(MIN);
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

/** waitForComputer over `looks` (the last one stays), on a clock that only sleeps move,
    where calls before this one waited for the same shortage for `before` ms. */
const waitOver = (
	looks,
	{ maxWait = Number.POSITIVE_INFINITY, before = 0, isOfRun = true } = {},
) => {
	const said = [];
	const left = [...looks];
	let clock = 0;
	const room = waitForComputer({
		limits: { free: 3 * GB, busy: 0.9 },
		since: 0,
		maxWait,
		isOfRun,
		shortage: { see: () => before + clock },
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
		expect(room).toEqual({ kind: "ready" });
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

	it("outside a run of odin the command stays as it is, and the line does not say otherwise", () => {
		const { said } = waitOver([LOW], { isOfRun: false });
		expect(said.at(-1)).toBe(
			"waited 10 min for memory: 1.2 GB free, 3 GB needed; it starts now",
		);
	});

	it("when calls before it waited that long already, it starts after one look", () => {
		const { room, said, clock } = waitOver([LOW], { before: 10 * MIN });
		expect(room).toEqual({ kind: "small" });
		expect(clock).toBe(2_000);
		expect(said.filter((line) => line.startsWith("waiting"))).toEqual([]);
		expect(waitOver([LOW], { before: 7 * MIN }).clock).toBeLessThan(4 * MIN);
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
			room: { kind: "ready" },
			said: [],
		});
		expect(waitOver([{ free: null, busy: 0.97 }, FINE]).said[0]).toContain(
			"the processor",
		);
	});
});

describe("the workers of a command that starts small", () => {
	const repo = () => {
		const dir = temp();
		git(dir, "init", "-q");
		return dir;
	};
	const vitest = ["npx", "vitest", "run"];
	const stryker = ["npx", "stryker", "run"];

	it("inside a run of odin the share is the small one", () => {
		const place = { cwd: repo(), cores: 12 };
		const env = {
			ODIN_RUN: "1",
			ODIN_RUN_WORKERS: "VITEST_MAX_WORKERS=4",
			VITEST_MAX_WORKERS: "4",
		};
		const given = (isSmall) =>
			heavyCall({ command: vitest, env }, { ...place, isSmall }).env
				.VITEST_MAX_WORKERS;
		expect([given(false), given(true)]).toEqual(["10", "2"]);
		expect(
			heavyCall({ command: stryker, env }, { ...place, isSmall: true }).command,
		).toEqual([...stryker, "--concurrency", "2"]);
	});

	it("the developer's own call always stays as it is", () => {
		const place = { cwd: repo(), cores: 12, isSmall: true };
		for (const command of [vitest, stryker, ["pnpm", "test"]]) {
			const call = { command, env: { PATH: "x" } };
			expect(heavyCall(call, place)).toEqual(call);
		}
	});

	it("Stryker keeps the concurrency of its config, by any name the call gives it", () => {
		const cwd = repo();
		const env = { ODIN_RUN: "1" };
		const called = (command, isSmall) =>
			heavyCall({ command, env }, { cwd, cores: 12, isSmall }).command;
		writeFileSync(join(cwd, "mutants.json"), '{ "concurrency": 3 }');
		const named = [...stryker, "mutants.json"];
		expect(called(named, false)).toEqual(named);
		for (const notes of ["stryker-notes.md", "stryker.config.md"])
			writeFileSync(join(cwd, notes), "Set the concurrency to 3.\n");
		expect(called(stryker, false)).toEqual([...stryker, "--concurrency", "10"]);
		writeFileSync(join(cwd, "stryker.config.json"), '{ "concurrency": 3 }');
		for (const isSmall of [false, true])
			expect(called(stryker, isSmall)).toEqual(stryker);
	});
});

describe("a slot whose call waits for room", () => {
	it("a second slot at work is told apart from one that waits, or ended", () => {
		const root = temp();
		const open = () => new Queue({ root, slots: 2 });
		const [a, b] = [open(), open()];
		const one = a.tryTake(a.join({ label: "a", folder: "/a" })).held;
		const two = b.tryTake(b.join({ label: "b", folder: "/b" })).held;
		expect(runsBeside(root, one)).toBe(false);
		startRun(two);
		expect(runsBeside(root, one)).toBe(true);
		expect(runsBeside(root, two)).toBe(false);
		releaseSlot(two);
		expect(runsBeside(root, one)).toBe(false);
	});

	it("while another queued command runs, the processor is not looked at", () => {
		const look = (runs) =>
			lookFor(
				{ free: 0, busy: 0.9 },
				() => {},
				() => runs,
			)().busy;
		expect(look(true)).toBeNull();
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
		"a --short run waits for memory too, and keeps the workers of a focused test",
		() => {
			const dir = temp();
			git(dir, "init", "-q");
			const name = "PYTEST_XDIST_AUTO_NUM_WORKERS";
			const show = ["--", NODE, "-p", `String(process.env.${name})`];
			const shares = { [name]: "4", ODIN_RUN_WORKERS: `${name}=4` };
			const env = { ...ANY_ROOM, ...shares, ODIN_RUN: "1" };
			expect(run(["--short", ...show], env, dir).stdout.trim()).toBe("4");
			expect(run(show, env, dir).stdout.trim()).toBe("2");
			const full = run(["--short", "--max-wait", "0", ...show], NO_ROOM, dir);
			expect(full.status).toBe(124);
			expect(full.stderr).toContain("waiting for memory");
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
		"after a shortage that was waited for, the next command starts at once: small in a run of odin, else as it is",
		() => {
			const dir = temp();
			git(dir, "init", "-q");
			mkdirSync(join(dir, "queue"));
			const now = Date.now();
			writeFileSync(
				join(dir, "queue", "short.json"),
				JSON.stringify({
					since: now - 11 * MIN,
					seen: now - MIN,
					short: ["memory"],
				}),
			);
			const name = "PYTEST_XDIST_AUTO_NUM_WORKERS";
			const show = ["--", NODE, "-p", `String(process.env.${name})`];
			const shares = { [name]: "4", ODIN_RUN_WORKERS: `${name}=4` };
			const inside = run(show, { ...NO_ROOM, ...shares, ODIN_RUN: "1" }, dir);
			expect(inside.stdout.trim()).toBe("2");
			expect(inside.stderr).toContain(
				"it starts now with 2 test workers at most",
			);
			const own = run(show, { ...NO_ROOM, [name]: "4" }, dir);
			expect(own.stdout.trim()).toBe("4");
			expect(own.stderr).toMatch(/GB needed; it starts now\r?\n/);
		},
		TIMEOUT,
	);

	it(
		"a call that waits for room shows life, so that nobody takes its slot",
		() => {
			const root = temp();
			const before = Date.now() - 5 * MIN;
			const queue = new Queue({ root, slots: 1 });
			const { held } = queue.tryTake(queue.join({ label: "a", folder: "/a" }));
			utimesSync(`${held}.json`, before / 1000, before / 1000);
			waitInSlot(
				{ root, held, env: {} },
				{
					limits: { free: 0, busy: 1 },
					since: 0,
					maxWait: 0,
					joined: 0,
				},
				{ now: () => 0, sleep: () => {}, say: () => {} },
			);
			expect(statSync(`${held}.json`).mtimeMs).toBeGreaterThan(before + MIN);
		},
		TIMEOUT,
	);
});
