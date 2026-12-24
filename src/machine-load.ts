// machine-load.ts: how much memory a program can still get on this computer, and how much
// of its processor is in use, for `odin queue` (queue-load.ts). What cannot be measured is
// null, never a guess: a wrong number would hold work back for nothing.
//
// Memory. "Free" alone is too low where the system keeps files in memory that it gives up
// at once when a program needs room:
//   Windows  os.freemem() counts that memory as free already (Available in Task Manager);
//   Linux    MemAvailable in /proc/meminfo, the kernel's own estimate. A container with a
//            limit of its own shows the memory of the whole computer there;
//   macOS    os.freemem() is the free pages alone, so vm_stat, a part of macOS, is asked:
//            the free, the speculative and the inactive pages.
//
// Processor. os.loadavg() is always 0 on Windows, so its idle time is read at two moments,
// against all its time:
//   Windows, macOS  os.cpus();
//   Linux    /proc/stat, since os.cpus() leaves out the time that a core waits for a disk,
//            which is idle time too. In a container it shows the whole computer, whose
//            other work the caller cannot see or wait for, so there it is null.
//
// Importable: lookAt, availableMemory, processorTime, Look.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { type CpuInfo, cpus, freemem } from "node:os";

/** The memory that is available, in bytes, and the share of the processor in use, from 0
    to 1; each null when it cannot be measured. */
export type Look = {
	readonly free: number | null;
	readonly busy: number | null;
};

const VM_STAT = "/usr/bin/vm_stat";
const VM_STAT_MS = 5_000;

/** What container programs leave inside one. */
const CONTAINER_FILES = ["/.dockerenv", "/run/.containerenv"];
const CONTAINER_GROUP = /docker|containerd|kubepods|libpod|lxc|^0::\/$/m;

const SYSTEM = {
	platform: process.platform as string,
	freemem,
	meminfo: (): string => readFileSync("/proc/meminfo", "utf-8"),
	vmStat: (): string =>
		spawnSync(VM_STAT, { encoding: "utf-8", timeout: VM_STAT_MS }).stdout,
	cpus: (): readonly Pick<CpuInfo, "times">[] => cpus(),
	stat: (): string => readFileSync("/proc/stat", "utf-8"),
	isContainer: (): boolean =>
		CONTAINER_FILES.some((file) => existsSync(file)) ||
		CONTAINER_GROUP.test(readFileSync("/proc/1/cgroup", "utf-8")),
};

/** Where the numbers come from on each system. */
type System = typeof SYSTEM;
type MemoryProbe = Pick<System, "platform" | "freemem" | "meminfo" | "vmStat">;
type TimeProbe = Pick<System, "platform" | "cpus" | "stat" | "isContainer">;

/** The number behind `name` in `text`; NaN without one. */
const numberAt = (text: string, name: string): number =>
	Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);

const PAGES = ["Pages free", "Pages speculative", "Pages inactive"];

const vmStatFree = (text: string): number => {
	const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
	return PAGES.reduce((sum, name) => sum + numberAt(text, name), 0) * size;
};

const MEMORY: { readonly [platform: string]: (at: MemoryProbe) => number } = {
	win32: (at) => at.freemem(),
	linux: (at) => numberAt(at.meminfo(), "MemAvailable") * 1024,
	darwin: (at) => vmStatFree(at.vmStat()),
};

/** The bytes a program can still get; null when this system does not say. */
export const availableMemory = (at: MemoryProbe = SYSTEM): number | null => {
	try {
		const bytes = MEMORY[at.platform]?.(at);
		return bytes !== undefined && Number.isFinite(bytes) ? bytes : null;
	} catch {
		return null;
	}
};

/** The time of all cores together so far, and how much of it they had nothing to do. */
type Time = { readonly idle: number; readonly all: number };

const sumOf = (numbers: readonly number[]): number =>
	numbers.reduce((sum, n) => sum + n, 0);

const coresTime = (at: TimeProbe): Time => {
	const times = at.cpus().map((core) => core.times);
	return {
		idle: sumOf(times.map(({ idle }) => idle)),
		all: sumOf(times.flatMap((time) => Object.values(time))),
	};
};

/** The first line of /proc/stat: user, nice, system, idle, iowait, irq, softirq, steal,
    then the time of guests, which user holds already. */
const statTime = (at: TimeProbe): Time | null => {
	if (at.isContainer()) return null;
	const [, line = ""] = /^cpu +([\d ]+)$/m.exec(at.stat()) ?? [];
	const times = line.split(" ").slice(0, 8).map(Number);
	const [, , , idle = 0, iowait = 0] = times;
	return times.length === 8 ? { idle: idle + iowait, all: sumOf(times) } : null;
};

/** The processor's time so far; null when it cannot be told, or tells nothing here. */
export const processorTime = (at: TimeProbe = SYSTEM): Time | null => {
	try {
		return at.platform === "linux" ? statTime(at) : coresTime(at);
	} catch {
		return null;
	}
};

/** The share in use between two moments; null when the counters did not move. */
const busyBetween = (before: Time, after: Time | null): number | null => {
	if (after === null || after.all <= before.all) return null;
	const idle = (after.idle - before.idle) / (after.all - before.all);
	return Math.min(1, Math.max(0, 1 - idle));
};

type Looking = {
	/** What the caller wants free, and at most in use. */
	readonly limits: { readonly free: number; readonly busy: number };
	readonly memory?: () => number | null;
	readonly time?: () => Time | null;
	readonly sleep: (ms: number) => void;
};

/** The computer over `ms`: the lower one of two readings of the memory counts. */
const sample = (
	{ memory = availableMemory, time = processorTime, sleep }: Looking,
	ms: number,
): Look => {
	const free = memory();
	const before = time();
	if (before === null) return { free, busy: null };
	sleep(ms);
	const busy = busyBetween(before, time());
	const later = memory();
	return {
		free: free === null || later === null ? later : Math.min(free, later),
		busy,
	};
};

const QUICK_MS = 200;
/** One short burst must not look like a full processor. */
const SAMPLE_MS = 2_000;
/** What counts as near a limit: less than a quarter more memory than wanted, or less than
    this share of the processor below it. */
const NEAR_MEMORY = 1.25;
const NEAR_BUSY = 0.15;

/** One look: a quick one, and a longer one only when that came near a limit, so that a
    free computer costs next to nothing. */
export const lookAt = (at: Looking): Look => {
	const quick = sample(at, QUICK_MS);
	const { free, busy } = quick;
	const isNear =
		(free ?? Number.POSITIVE_INFINITY) < at.limits.free * NEAR_MEMORY ||
		(busy ?? 0) > at.limits.busy - NEAR_BUSY;
	return isNear ? sample(at, SAMPLE_MS) : quick;
};
