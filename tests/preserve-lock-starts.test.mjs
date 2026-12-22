// tests/preserve-lock-starts.test.mjs: asking the system when a lock's process started
// costs a program each time (PowerShell on Windows), so `odin run --questions`, which
// looks at the lock of every worktree, asks once per pid (src/preserve-lock.ts).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/process-alive.ts", async (original) => ({
	...(await original()),
	startOf: vi.fn(() => Date.now() - 60_000),
}));

const { startOf } = await import("../src/process-alive.ts");
const { isLockHeld, rememberStarts } = await import("../src/preserve-lock.ts");

let dir;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "odin-lock-starts-"));
	vi.mocked(startOf).mockClear();
	vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

/** `count` locks held by this process. */
const locks = (count) =>
	Array.from({ length: count }, (_, at) => {
		const root = join(dir, String(at));
		mkdirSync(join(root, "lock"), { recursive: true });
		writeFileSync(
			join(root, "lock", "owner.json"),
			JSON.stringify({
				pid: process.pid,
				host: hostname(),
				started_at: new Date(),
			}),
		);
		return { root };
	});

const lookAll = (stores) => {
	for (const store of stores) {
		expect(isLockHeld(store, new Date())).toBe(true);
		vi.advanceTimersByTime(10_000);
	}
};

describe("the start of a lock's process", () => {
	it("is asked once per pid during a call that looks at many locks", () => {
		const stores = locks(4);
		rememberStarts(() => lookAll(stores));
		expect(startOf).toHaveBeenCalledTimes(1);
	});

	it("is asked again after a few seconds outside such a call", () => {
		vi.advanceTimersByTime(10_000);
		lookAll(locks(2));
		expect(startOf).toHaveBeenCalledTimes(2);
	});
});
