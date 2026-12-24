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
// Processor. os.loadavg() is always 0 on Windows, so it is measured the same way on every
// system: the idle time of all cores (os.cpus) at two moments, against all their time.
//
// Importable: lookAt, availableMemory, Look.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type CpuInfo, freemem, cpus as systemCpus } from "node:os";

/** The memory that is available, in bytes, and the share of the processor in use, from 0
    to 1; each null when it cannot be measured. */
export type Look = {
	readonly free: number | null;
	readonly busy: number | null;
};

/** Where the numbers come from on each system. */
type Probe = {
	readonly platform: string;
	readonly freemem: () => number;
	readonly meminfo: () => string;
	readonly vmStat: () => string;
};

const VM_STAT = "/usr/bin/vm_stat";
const VM_STAT_MS = 5_000;

const SYSTEM: Probe = {
	platform: process.platform,
	freemem,
	meminfo: () => readFileSync("/proc/meminfo", "utf-8"),
	vmStat: () =>
		spawnSync(VM_STAT, {
			encoding: "utf-8",
			timeout: VM_STAT_MS,
		}).stdout,
};

/** The number behind `name` in `text`; NaN without one. */
const numberAt = (text: string, name: string): number =>
	Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);

const PAGES = ["Pages free", "Pages speculative", "Pages inactive"];

const vmStatFree = (text: string): number => {
	const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
	return PAGES.reduce((sum, name) => sum + numberAt(text, name), 0) * size;
};

const READERS: { readonly [platform: string]: (probe: Probe) => number } = {
	win32: (probe) => probe.freemem(),
	linux: (probe) => numberAt(probe.meminfo(), "MemAvailable") * 1024,
	darwin: (probe) => vmStatFree(probe.vmStat()),
};

/** The bytes a program can still get; null when this system does not say. */
export const availableMemory = (probe: Probe = SYSTEM): number | null => {
	try {
		const bytes = READERS[probe.platform]?.(probe);
		return bytes !== undefined && Number.isFinite(bytes) ? bytes : null;
	} catch {
		return null;
	}
};

type Cores = readonly Pick<CpuInfo, "times">[];
type Times = { readonly idle: number; readonly all: number };

const timesOf = (cores: Cores): Times =>
	cores.reduce(
		(sum, { times }) => ({
			idle: sum.idle + times.idle,
			all: sum.all + Object.values(times).reduce((a, b) => a + b, 0),
		}),
		{ idle: 0, all: 0 },
	);

/** The share in use between two samples; null when the counters did not move. */
const busyBetween = (before: Times, after: Times): number | null => {
	const all = after.all - before.all;
	if (!(all > 0)) return null;
	return Math.min(1, Math.max(0, 1 - (after.idle - before.idle) / all));
};

/** How long the processor is watched: one short burst must not look like a full one. */
const SAMPLE_MS = 2_000;

/** One look, which takes SAMPLE_MS. The memory is read before and after it, and the lower
    reading counts. */
export const lookAt = ({
	memory = availableMemory,
	cpus = systemCpus,
	sleep,
}: {
	readonly memory?: () => number | null;
	readonly cpus?: () => Cores;
	readonly sleep: (ms: number) => void;
}): Look => {
	const free = memory();
	const before = cpus();
	if (before.length === 0) return { free, busy: null };
	sleep(SAMPLE_MS);
	const busy = busyBetween(timesOf(before), timesOf(cpus()));
	const later = memory();
	return {
		free: free === null || later === null ? later : Math.min(free, later),
		busy,
	};
};
